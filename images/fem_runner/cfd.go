package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
)

// A job cfd_wind (docs/cfd_viento.md) calculates a case of OpenFOAM for each direction of the wind, which depends only
// on the buildings and the grid: the cases are kept in the bucket, in the folder cfd_cache/<key>/ of the digital twin
// (the job's Cache), so that a new forecast over the same buildings only mixes them. Before femgo calculates, the
// replica asks it for the key of the cases (femgo job -key) and brings those in the bucket to cache/ of the job's folder;
// each new case that femgo tells (event "case") is uploaded at once, so that an attempt that starts again does not
// calculate it again either.

var (
	cfdKey      = regexp.MustCompile(`^[0-9a-f]{16}$`)
	cfdCaseFile = regexp.MustCompile(`^case_[0-9]{3}\.[0-9]\.bin$`)
)

// bringCases downloads the cases of a job cfd_wind to cache/ of its folder; ok is false when the attempt must not go on
func (r *Runner) bringCases(ctx context.Context, dir string, job JobMessage) (key string, res attemptResult, ok bool) {
	key, err := r.casesKey(ctx, dir)
	if err != nil {
		return "", attemptResult{err: err}, false
	}
	keys, err := r.store.List(ctx, job.Cache+key+"/")
	if err != nil {
		return "", attemptResult{err: fmt.Errorf("the cases of CFD could not be listed: %w", err)}, false
	}
	local := filepath.Join(dir, "cache")
	if err := os.MkdirAll(local, 0o700); err != nil {
		return "", attemptResult{err: err}, false
	}
	n := 0
	for _, k := range keys {
		name := path.Base(k)
		if !cfdCaseFile.MatchString(name) || path.Dir(k)+"/" != job.Cache+key+"/" {
			continue
		}
		if err := r.store.Download(ctx, k, filepath.Join(local, name)); err != nil {
			return "", attemptResult{err: fmt.Errorf("a case of CFD could not be read: %w", err)}, false
		}
		n++
	}
	r.log.Info("The cases of CFD already calculated", "job", job.JobId, "key", key, "cases", n)
	return key, attemptResult{}, true
}

// casesKey asks femgo for the key of the cases of the job in dir
func (r *Runner) casesKey(ctx context.Context, dir string) (string, error) {
	cmd := exec.CommandContext(ctx, r.cfg.Femgo, "job", "-key", dir)
	var out, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &stderr
	runErr := cmd.Run()
	s := bufio.NewScanner(&out)
	for s.Scan() {
		var e struct {
			Event string `json:"event"`
			Key   string `json:"key"`
			Error string `json:"error"`
		}
		if json.Unmarshal(s.Bytes(), &e) != nil {
			continue
		}
		switch {
		case e.Event == "key" && cfdKey.MatchString(e.Key):
			return e.Key, nil
		case e.Event == "failed":
			return "", fmt.Errorf("the cases of CFD: %s", e.Error)
		}
	}
	return "", fmt.Errorf("femgo did not tell the key of the cases of CFD: %v %s", runErr, bytes.TrimSpace(stderr.Bytes()))
}

// cfdCase uploads a case of CFD, file (cache/case_090.0.bin) in the folder of the attempt dir
func (u *uploader) cfdCase(dir, file string) {
	if u.cases == "" || !filepath.IsLocal(file) || path.Dir(file) != "cache" || !cfdCaseFile.MatchString(path.Base(file)) {
		u.r.log.Warn("A case of CFD out of its folder is not uploaded", "job", u.job.JobId, "file", file)
		return
	}
	u.tasks <- func() {
		ctx, cancel := u.context()
		defer cancel()
		if err := u.r.store.Upload(ctx, filepath.Join(dir, filepath.FromSlash(file)), u.cases+path.Base(file)); err != nil {
			u.r.log.Warn("A case of CFD could not be uploaded", "job", u.job.JobId, "file", file, "error", err)
		}
	}
}
