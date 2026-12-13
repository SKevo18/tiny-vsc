package extensions

import (
	"context"
	"strings"
	"sync"
	"time"

	"github.com/SKevo18/tiny-vsc/internal/rpc"
)

const (
	parallelRequests = 8
	controlListURL   = "https://main.vscode-cdn.net/extensions/marketplace.json"
	controlListTTL   = 4 * time.Hour
)

type replacement struct {
	ID          string `json:"id,omitempty"`
	DisplayName string `json:"displayName,omitempty"`
	URL         string `json:"url,omitempty"`
}

type release struct {
	Namespace   string       `json:"namespace"`
	Name        string       `json:"name"`
	Version     string       `json:"version"`
	PreRelease  bool         `json:"preRelease"`
	Deprecated  bool         `json:"deprecated"`
	Replacement *replacement `json:"replacement,omitempty"`
}

type deprecation struct {
	Replacement    *replacement `json:"replacement,omitempty"`
	Settings       []string     `json:"settings,omitempty"`
	AdditionalInfo string       `json:"additionalInfo,omitempty"`
}

type controlList struct {
	Malicious  []string               `json:"malicious"`
	Deprecated map[string]deprecation `json:"deprecated"`
}

func parseReplacement(value any) *replacement {
	entry, _ := value.(map[string]any)
	address, urlOK := entry["url"].(string)
	displayName, nameOK := entry["displayName"].(string)
	if !urlOK && !nameOK {
		return nil
	}
	result := &replacement{URL: address, DisplayName: displayName}
	if path, ok := strings.CutPrefix(address, openVSX+"/extension/"); ok {
		namespace, name, found := strings.Cut(strings.TrimRight(path, "/"), "/")
		if found && validPart(namespace) && validPart(name) {
			result.ID = strings.ToLower(namespace + "." + name)
		}
	}
	return result
}

func parseRelease(metadata map[string]any) (release, bool) {
	namespace, nsOK := metadata["namespace"].(string)
	name, nameOK := metadata["name"].(string)
	version, versionOK := metadata["version"].(string)
	if !nsOK || !nameOK || !versionOK {
		return release{}, false
	}
	return release{
		Namespace: namespace, Name: name, Version: version,
		PreRelease: metadata["preRelease"] == true, Deprecated: metadata["deprecated"] == true,
		Replacement: parseReplacement(metadata["replacement"]),
	}, true
}

func (s *Service) latest(ctx context.Context, ids []string) (map[string]release, error) {
	found := make(map[string]release)
	var networkError error
	var answered bool
	var mu sync.Mutex
	var wg sync.WaitGroup
	jobs := make(chan string)
	for range min(len(ids), parallelRequests) {
		wg.Go(func() {
			for id := range jobs {
				namespace, name, ok := strings.Cut(id, ".")
				if !ok {
					continue
				}
				address, err := (registryParams{Namespace: namespace, Name: name}).url()
				if err != nil {
					continue
				}
				metadata, err := s.getJSON(ctx, address)
				mu.Lock()
				if err != nil && rpc.ErrorOf(err).Code == "network" {
					networkError = err
				} else {
					answered = true
					if latest, ok := parseRelease(metadata); ok {
						found[strings.ToLower(id)] = latest
					}
				}
				mu.Unlock()
			}
		})
	}
	for _, id := range ids {
		if ctx.Err() != nil {
			break
		}
		jobs <- id
	}
	close(jobs)
	wg.Wait()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	// Missing extensions are normal. Fail the check only when no request received an answer.
	if networkError != nil && !answered {
		return nil, networkError
	}
	return found, nil
}

func parseControlList(value map[string]any) controlList {
	result := controlList{Malicious: []string{}, Deprecated: make(map[string]deprecation)}
	malicious, _ := value["malicious"].([]any)
	for _, item := range malicious {
		if id, ok := item.(string); ok {
			result.Malicious = append(result.Malicious, strings.ToLower(id))
		}
	}
	deprecated, _ := value["deprecated"].(map[string]any)
	for id, item := range deprecated {
		entry, ok := item.(map[string]any)
		if !ok && item != true {
			continue
		}
		var d deprecation
		d.AdditionalInfo, _ = entry["additionalInfo"].(string)
		ext, _ := entry["extension"].(map[string]any)
		if next, ok := ext["id"].(string); ok {
			name, _ := ext["displayName"].(string)
			d.Replacement = &replacement{ID: strings.ToLower(next), DisplayName: name}
		}
		settings, _ := entry["settings"].([]any)
		for _, item := range settings {
			if setting, ok := item.(string); ok {
				d.Settings = append(d.Settings, setting)
			}
		}
		result.Deprecated[strings.ToLower(id)] = d
	}
	return result
}

func (s *Service) controlList(ctx context.Context) (controlList, error) {
	s.controlMu.Lock()
	defer s.controlMu.Unlock()
	if time.Since(s.fetched) < controlListTTL {
		return s.control, nil
	}
	data, err := s.getJSON(ctx, controlListURL)
	if err != nil {
		return controlList{}, err
	}
	s.control = parseControlList(data)
	s.fetched = time.Now()
	return s.control, nil
}
