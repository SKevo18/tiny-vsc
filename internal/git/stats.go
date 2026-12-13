package git

import (
	"cmp"
	"context"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	topAuthorsWithSeries = 12
	maxAuthors           = 200
	maxHotspots          = 60
)

type activity struct {
	Commits   int    `json:"commits"`
	Additions uint64 `json:"additions"`
	Deletions uint64 `json:"deletions"`
}

func (a *activity) add(additions, deletions uint64) {
	a.Commits++
	a.Additions += additions
	a.Deletions += deletions
}

type totals struct {
	activity
	Authors      int   `json:"authors"`
	FilesTouched int   `json:"filesTouched"`
	FirstTime    int64 `json:"firstTime"`
	LastTime     int64 `json:"lastTime"`
}

type week struct {
	Start string `json:"start"`
	activity
	Authors int `json:"authors"`
}

type author struct {
	Name  string `json:"name"`
	Email string `json:"email"`
	activity
	Files      int     `json:"files"`
	ActiveDays int     `json:"activeDays"`
	First      int64   `json:"first"`
	Last       int64   `json:"last"`
	Index      float64 `json:"index"`
	Weekly     []int   `json:"weekly"`
}

type hotspot struct {
	Path string `json:"path"`
	activity
	Authors int `json:"authors"`
}

type repoStats struct {
	Totals    totals    `json:"totals"`
	Days      [][2]any  `json:"days"`
	Weeks     []week    `json:"weeks"`
	Punchcard [][24]int `json:"punchcard"`
	Authors   []author  `json:"authors"`
	Hotspots  []hotspot `json:"hotspots"`
	Truncated bool      `json:"truncated"`
}

func stats(ctx context.Context, repo, rev, since string, maxCommits uint) (repoStats, error) {
	args := []string{"log", rev, "--no-merges", "--no-renames", "--numstat",
		"--format=%x1e%aN%x1f%aE%x1f%at%x1f%ai", "--max-count=" + strconv.FormatUint(uint64(maxCommits), 10)}
	if since != "" {
		args = append(args, "--since="+since)
	}
	log, tree, err, treeErr := runPair(ctx, repo, args, []string{"ls-tree", "-r", "-z", "--name-only", rev})
	if err != nil {
		if emptyHistory(err) {
			return repoStats{Days: [][2]any{}, Weeks: []week{}, Punchcard: [][24]int{}, Authors: []author{}, Hotspots: []hotspot{}}, nil
		}
		return repoStats{}, err
	}
	// If the revision is a range rather than a tree, include all touched paths.
	existing := make(map[string]struct{})
	if treeErr == nil {
		for path := range strings.SplitSeq(tree, "\x00") {
			if path != "" {
				existing[path] = struct{}{}
			}
		}
	}
	result := aggregate(log, existing)
	result.Truncated = uint(result.Totals.Commits) >= maxCommits
	return result, nil
}

type authorAgg struct {
	author
	files  map[string]struct{}
	days   map[string]struct{}
	weekly map[string]int
}

type bucket struct {
	activity
	authors map[string]struct{}
}

func recordActivity(buckets map[string]*bucket, key, email string, additions, deletions uint64) {
	b := buckets[key]
	if b == nil {
		b = &bucket{authors: make(map[string]struct{})}
		buckets[key] = b
	}
	b.add(additions, deletions)
	b.authors[email] = struct{}{}
}

func lineCount(s string) uint64 {
	n, err := strconv.ParseUint(s, 10, 64)
	if err != nil {
		return 0 // git reports '-' for binary files
	}
	return n
}

func (a *authorAgg) recordFiles(changes, key string, files map[string]*bucket) (additions, deletions uint64) {
	for line := range strings.SplitSeq(changes, "\n") {
		adds, rest, _ := strings.Cut(line, "\t")
		dels, path, ok := strings.Cut(rest, "\t")
		if !ok {
			continue
		}
		path = strings.TrimSuffix(path, "\r")
		added, deleted := lineCount(adds), lineCount(dels)
		additions += added
		deletions += deleted
		a.files[path] = struct{}{}
		recordActivity(files, path, key, added, deleted)
	}
	return additions, deletions
}

// Fold each commit directly into the summaries rather than retaining the full numstat list.
func aggregate(log string, existing map[string]struct{}) repoStats {
	days := make(map[string]int)
	weeks := make(map[string]*bucket)
	authors := make(map[string]*authorAgg)
	files := make(map[string]*bucket)
	result := repoStats{Punchcard: make([][24]int, 7), Weeks: []week{}}
	t := &result.Totals
	var firstWeek, lastWeek time.Time
	for chunk := range strings.SplitSeq(log, "\x1e") {
		header, changes, _ := strings.Cut(chunk, "\n")
		name, header, _ := strings.Cut(header, "\x1f")
		email, header, _ := strings.Cut(header, "\x1f")
		unix, local, _ := strings.Cut(header, "\x1f")
		if len(local) < 13 {
			continue
		}
		// Use the author's wall clock, not the machine's time zone.
		day := local[:10]
		date, err := time.Parse(time.DateOnly, day)
		if err != nil {
			continue
		}
		hour, err := strconv.ParseUint(local[11:13], 10, 8)
		if err != nil {
			continue
		}
		weekday := (int(date.Weekday()) + 6) % 7
		monday := date.AddDate(0, 0, -weekday)
		start := monday.Format(time.DateOnly)
		when := timestamp(unix)
		if t.Commits == 0 || monday.Before(firstWeek) {
			firstWeek = monday
		}
		if t.Commits == 0 || monday.After(lastWeek) {
			lastWeek = monday
		}
		if t.Commits == 0 || when < t.FirstTime {
			t.FirstTime = when
		}
		t.LastTime = max(t.LastTime, when)
		days[day]++
		result.Punchcard[weekday][min(hour, 23)]++

		key := strings.ToLower(email)
		a := authors[key]
		if a == nil {
			a = &authorAgg{
				author: author{Name: name, Email: email, First: when, Last: when, Weekly: []int{}},
				files:  make(map[string]struct{}), days: make(map[string]struct{}), weekly: make(map[string]int),
			}
			authors[key] = a
		}
		a.First, a.Last = min(a.First, when), max(a.Last, when)
		a.days[day] = struct{}{}
		a.weekly[start]++
		additions, deletions := a.recordFiles(changes, key, files)
		t.add(additions, deletions)
		a.add(additions, deletions)
		recordActivity(weeks, start, key, additions, deletions)
	}
	t.Authors, t.FilesTouched = len(authors), len(files)
	result.Days = make([][2]any, 0, len(days))
	for _, day := range slices.Sorted(maps.Keys(days)) {
		result.Days = append(result.Days, [2]any{day, days[day]})
	}
	if t.Commits != 0 {
		for start := firstWeek; !start.After(lastWeek); start = start.AddDate(0, 0, 7) {
			w := week{Start: start.Format(time.DateOnly)}
			if b := weeks[w.Start]; b != nil {
				w.activity, w.Authors = b.activity, len(b.authors)
			}
			result.Weeks = append(result.Weeks, w)
		}
	}
	result.Authors = rankAuthors(authors, result.Weeks, *t)
	result.Hotspots = hotspots(files, existing)
	return result
}

func rankAuthors(authors map[string]*authorAgg, weeks []week, t totals) []author {
	var days, files int
	for _, a := range authors {
		a.ActiveDays, a.Files = len(a.days), len(a.files)
		days += a.ActiveDays
		files += a.Files
	}
	lines := max(1, t.Additions+t.Deletions)
	ranked := make([]*authorAgg, 0, len(authors))
	for _, a := range authors {
		a.Index = 100 * (0.35*float64(a.Commits)/float64(t.Commits) +
			0.35*float64(a.Additions+a.Deletions)/float64(lines) +
			0.15*float64(a.ActiveDays)/float64(days) +
			0.15*float64(a.Files)/float64(max(1, files)))
		ranked = append(ranked, a)
	}
	slices.SortFunc(ranked, func(a, b *authorAgg) int {
		return cmp.Or(cmp.Compare(b.Index, a.Index), cmp.Compare(b.Commits, a.Commits), strings.Compare(a.Email, b.Email))
	})
	out := make([]author, min(len(ranked), maxAuthors))
	for i, a := range ranked[:len(out)] {
		out[i] = a.author
		if i < topAuthorsWithSeries {
			out[i].Weekly = make([]int, len(weeks))
			for j, w := range weeks {
				out[i].Weekly[j] = a.weekly[w.Start]
			}
		}
	}
	return out
}

func hotspots(files map[string]*bucket, existing map[string]struct{}) []hotspot {
	out := make([]hotspot, 0, len(files))
	for path, b := range files {
		if _, ok := existing[path]; len(existing) != 0 && !ok {
			continue
		}
		out = append(out, hotspot{path, b.activity, len(b.authors)})
	}
	slices.SortFunc(out, func(a, b hotspot) int {
		return cmp.Or(cmp.Compare(b.Commits, a.Commits), cmp.Compare(b.Additions+b.Deletions, a.Additions+a.Deletions), strings.Compare(a.Path, b.Path))
	})
	return out[:min(len(out), maxHotspots)]
}
