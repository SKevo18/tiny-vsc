package extensions

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

const (
	openVSX        = "https://open-vsx.org"
	requestTimeout = 5 * time.Minute
	downloadIdle   = 60 * time.Second
	maxResponse    = 32 << 20
)

var registryClient = func() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.DialContext = (&net.Dialer{Timeout: 20 * time.Second, KeepAlive: 30 * time.Second}).DialContext
	transport.ResponseHeaderTimeout = downloadIdle
	transport.MaxIdleConnsPerHost = parallelRequests
	return &http.Client{Transport: transport, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 10 {
			return errors.New("too many registry redirects")
		}
		if req.URL.Scheme != "https" {
			return errors.New("insecure registry redirect")
		}
		return nil
	}}
}()

type searchParams struct {
	Query  string `json:"query"`
	Offset uint32 `json:"offset"`
	Size   uint32 `json:"size"`
}

func (p searchParams) url() string {
	q := url.Values{
		"query": {p.Query}, "offset": {strconv.FormatUint(uint64(p.Offset), 10)},
		"size":   {strconv.FormatUint(uint64(min(p.Size, 100)), 10)},
		"sortBy": {"relevance"}, "sortOrder": {"desc"},
	}
	return openVSX + "/api/-/search?" + q.Encode()
}

type registryParams struct {
	Namespace string  `json:"namespace"`
	Name      string  `json:"name"`
	Version   *string `json:"version"`
}

func (p registryParams) url() (string, error) {
	if !validPart(p.Namespace) || !validPart(p.Name) || p.Version != nil && !validPart(*p.Version) {
		return "", rpc.Fail("invalidParams", "invalid Open VSX extension id")
	}
	address := openVSX + "/api/" + p.Namespace + "/" + p.Name
	if p.Version != nil {
		address += "/" + *p.Version
	}
	return address, nil
}

func (s *Service) get(ctx context.Context, address string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, rpc.Fail("network", err.Error())
	}
	if req.URL.Scheme != "https" || req.URL.Host == "" || req.URL.User != nil {
		return nil, rpc.Fail("network", "invalid registry URL")
	}
	req.Header.Set("User-Agent", "tiny-vsc/"+s.version)
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, rpc.Fail("network", err.Error())
	}
	return resp, nil
}

func (s *Service) fetch(ctx context.Context, address string) ([]byte, int, error) {
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	resp, err := s.get(ctx, address)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxResponse+1))
	if err != nil {
		return nil, 0, rpc.Fail("network", err.Error())
	}
	if len(data) > maxResponse {
		return nil, 0, rpc.Fail("network", "registry response exceeds 32 MiB")
	}
	return data, resp.StatusCode, nil
}

func (s *Service) getJSON(ctx context.Context, address string) (map[string]any, error) {
	data, status, err := s.fetch(ctx, address)
	if err != nil {
		return nil, err
	}
	var body map[string]any
	if err := json.Unmarshal(data, &body); err != nil {
		return nil, rpc.Fail("network", err.Error())
	}
	if status < 200 || status >= 300 {
		message, ok := body["error"].(string)
		if !ok {
			message = fmt.Sprintf("Open VSX answered %d %s", status, http.StatusText(status))
		}
		if status == http.StatusNotFound {
			return nil, rpc.Fail("notFound", message)
		}
		return nil, rpc.Fail("failed", message)
	}
	return body, nil
}

type details struct {
	Metadata  map[string]any `json:"metadata"`
	Readme    *string        `json:"readme"`
	Changelog *string        `json:"changelog"`
}

func (s *Service) details(ctx context.Context, metadata map[string]any) details {
	files, _ := metadata["files"].(map[string]any)
	result := details{Metadata: metadata}
	var wg sync.WaitGroup
	for key, dest := range map[string]**string{"readme": &result.Readme, "changelog": &result.Changelog} {
		if address, ok := files[key].(string); ok {
			wg.Go(func() {
				data, status, err := s.fetch(ctx, address)
				if err == nil && status >= 200 && status < 300 {
					*dest = new(string(data))
				}
			})
		}
	}
	wg.Wait()
	return result
}

func targetPlatform() string {
	platform := runtime.GOOS
	switch platform {
	case "windows":
		platform = "win32"
	case "linux":
		if _, err := os.Stat("/etc/alpine-release"); err == nil {
			platform = "alpine"
		}
	case "darwin":
	default:
		return ""
	}
	switch runtime.GOARCH {
	case "amd64":
		return platform + "-x64"
	case "arm64":
		return platform + "-arm64"
	case "arm":
		return platform + "-armhf"
	default:
		return ""
	}
}

// files.download can point to an arbitrary platform. Only use it for universal packages.
func downloadURL(metadata map[string]any, target string) string {
	downloads, _ := metadata["downloads"].(map[string]any)
	if len(downloads) == 0 {
		files, _ := metadata["files"].(map[string]any)
		address, _ := files["download"].(string)
		return address
	}
	if address, ok := downloads[target].(string); ok && target != "" {
		return address
	}
	address, _ := downloads["universal"].(string)
	return address
}

// A large download may take longer than requestTimeout. Cancel only when reads stall.
type downloadReader struct {
	body io.Reader
	idle *time.Timer
}

func (r downloadReader) Read(p []byte) (int, error) {
	n, err := r.body.Read(p)
	if n > 0 {
		r.idle.Reset(downloadIdle)
	}
	if err != nil && err != io.EOF {
		return n, rpc.Fail("network", err.Error())
	}
	return n, err
}

func (s *Service) download(ctx context.Context, id string, metadata map[string]any) (installed, error) {
	target := targetPlatform()
	address := downloadURL(metadata, target)
	if address == "" {
		if target == "" {
			target = "this platform"
		}
		return installed{}, rpc.Fail("notFound", id+" has no download for "+target)
	}
	if err := os.MkdirAll(s.dir, 0755); err != nil {
		return installed{}, err
	}
	file, err := os.CreateTemp(s.dir, ".download-*.vsix")
	if err != nil {
		return installed{}, err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if err := s.downloadTo(ctx, address, file); err != nil {
		return installed{}, err
	}
	return s.installVSIX(ctx, file, strings.ToLower(id))
}

func (s *Service) downloadTo(ctx context.Context, address string, file *os.File) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	resp, err := s.get(ctx, address)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return rpc.Fail("network", "Open VSX answered "+resp.Status)
	}
	if resp.ContentLength > maxVSIX {
		return rpc.Fail("invalidData", "download exceeds 1 GiB")
	}
	idle := time.AfterFunc(downloadIdle, cancel)
	defer idle.Stop()
	n, err := io.Copy(file, io.LimitReader(downloadReader{resp.Body, idle}, maxVSIX+1))
	if err != nil {
		return err
	}
	if n > maxVSIX {
		return rpc.Fail("invalidData", "download exceeds 1 GiB")
	}
	return nil
}
