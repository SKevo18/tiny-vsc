package git

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/SKevo18/tiny-vsc/internal/process"
	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

const githubAPI = "https://api.github.com"

type githubClient struct {
	client    *http.Client
	userAgent string
	mu        sync.Mutex
	cached    *credential
}

type credential struct {
	token  string
	source string
}

type authParams struct {
	Token   *string `json:"token"`
	Refresh bool    `json:"refresh"`
}

type apiParams struct {
	Method string          `json:"method"`
	Path   string          `json:"path"`
	Body   json.RawMessage `json:"body"`
	Accept *string         `json:"accept"`
}

type apiResponse struct {
	Status int     `json:"status"`
	Link   *string `json:"link"`
	Body   any     `json:"body"`
}

func newGitHubClient(version string) githubClient {
	return githubClient{
		client:    &http.Client{Timeout: 60 * time.Second, CheckRedirect: githubRedirect},
		userAgent: "tiny-vsc/" + version,
	}
}

func githubRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= 10 {
		return errors.New("too many redirects")
	}
	if req.URL.Scheme != "https" || req.URL.User != nil {
		return http.ErrUseLastResponse
	}
	if req.URL.Host != "api.github.com" {
		// GitHub redirects downloads to signed URLs. Never forward the bearer token.
		if req.Method != http.MethodGet && req.Method != http.MethodHead {
			return http.ErrUseLastResponse
		}
		req.Header.Del("Authorization")
		req.Header.Del("Referer")
	}
	return nil
}

// GitHub dispatches github.* requests. Only github.token returns a credential to the editor.
func (s *Service) GitHub(ctx context.Context, name string, p json.RawMessage) (any, error) {
	g := &s.github
	switch name {
	case "auth", "token":
		var q authParams
		if len(p) > 0 {
			if err := rpc.Decode(p, &q); err != nil {
				return nil, err
			}
		}
		cred := g.resolve(ctx, q.Token, q.Refresh || name == "auth" && q.Token != nil)
		if name == "token" {
			if cred == nil {
				return nil, nil
			}
			return map[string]string{"token": cred.token, "source": cred.source}, nil
		}
		if cred == nil {
			return map[string]bool{"authenticated": false}, nil
		}
		return g.authenticate(ctx, cred)
	case "api":
		q := apiParams{Method: http.MethodGet}
		if err := rpc.Decode(p, &q); err != nil {
			return nil, err
		}
		if q.Path == "" {
			return nil, rpc.Fail("invalidParams", "path is required")
		}
		cred := g.resolve(ctx, nil, false)
		if cred == nil {
			return nil, rpc.Fail("unauthenticated", "sign in with `gh auth login` or set github.token")
		}
		return g.request(ctx, q, cred.token)
	case "logout":
		g.clear(nil)
		return nil, nil
	default:
		return nil, rpc.Unknown(name)
	}
}

func (g *githubClient) clear(cred *credential) {
	g.mu.Lock()
	defer g.mu.Unlock()
	// A failed /user request may finish after another sign-in has succeeded.
	if cred == nil || cred == g.cached {
		g.cached = nil
	}
}

func (g *githubClient) resolve(ctx context.Context, explicit *string, refresh bool) *credential {
	g.mu.Lock()
	defer g.mu.Unlock()
	if refresh {
		g.cached = nil
	}
	if explicit != nil {
		if token := strings.TrimSpace(*explicit); token != "" {
			g.cached = &credential{token, "settings"}
		}
	}
	if g.cached != nil {
		return g.cached
	}
	env := process.Env()
	token, ok := env["GH_TOKEN"]
	if !ok {
		token = env["GITHUB_TOKEN"]
	}
	if token != "" {
		g.cached = &credential{token, "environment"}
	} else if process.Which("gh") != "" {
		out, err := process.Command(ctx, "gh", "auth", "token").Output()
		if err == nil {
			if token := strings.TrimSpace(string(out)); token != "" {
				g.cached = &credential{token, "gh"}
			}
		}
	}
	return g.cached
}

func (g *githubClient) authenticate(ctx context.Context, cred *credential) (any, error) {
	resp, err := g.request(ctx, apiParams{Method: http.MethodGet, Path: "/user"}, cred.token)
	if err != nil {
		return nil, err
	}
	if resp.Status != http.StatusOK {
		g.clear(cred)
		return map[string]any{"authenticated": false, "source": cred.source, "error": resp.Body}, nil
	}
	var user struct {
		Login     *string `json:"login"`
		Name      *string `json:"name"`
		AvatarURL *string `json:"avatar_url"`
	}
	if raw, ok := resp.Body.(json.RawMessage); ok {
		if err := json.Unmarshal(raw, &user); err != nil {
			return nil, rpc.Fail("network", "invalid GitHub user response")
		}
	}
	return map[string]any{
		"authenticated": true, "source": cred.source, "login": user.Login,
		"name": user.Name, "avatarUrl": user.AvatarURL,
	}, nil
}

func (g *githubClient) request(ctx context.Context, q apiParams, token string) (apiResponse, error) {
	endpoint := q.Path
	if strings.HasPrefix(endpoint, "/") {
		endpoint = githubAPI + endpoint
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "https" || u.Host != "api.github.com" || u.User != nil {
		return apiResponse{}, rpc.Fail("invalidParams", "path must start with / or https://api.github.com")
	}
	var body io.Reader
	if len(q.Body) > 0 && !bytes.Equal(q.Body, []byte("null")) {
		body = bytes.NewReader(q.Body)
	}
	req, err := http.NewRequestWithContext(ctx, q.Method, endpoint, body)
	if err != nil || q.Method == "" {
		return apiResponse{}, rpc.Fail("invalidParams", "invalid request method")
	}
	req.Header.Set("User-Agent", g.userAgent)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	accept := "application/vnd.github+json"
	if q.Accept != nil {
		accept = *q.Accept
	}
	req.Header.Set("Accept", accept)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := g.client.Do(req)
	if err != nil {
		// Redirect URLs can contain signed download parameters.
		if e, ok := errors.AsType[*url.Error](err); ok {
			err = e.Err
		}
		return apiResponse{}, rpc.Fail("network", err.Error())
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return apiResponse{}, rpc.Fail("network", err.Error())
	}
	result := apiResponse{Status: resp.StatusCode}
	if link := resp.Header.Get("Link"); link != "" {
		result.Link = &link
	}
	if strings.Contains(resp.Header.Get("Content-Type"), "json") && json.Valid(data) {
		result.Body = json.RawMessage(data)
	} else {
		result.Body = string(data)
	}
	return result, nil
}
