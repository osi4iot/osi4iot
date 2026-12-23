package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sync"
	"time"
)

// A study (parametric, reduced) is solved model by model: femgo job leaves the checkpoint of each one in points/ of its
// folder, which the replica uploads at once to the job's folder in the bucket (femJobs/<id>/points/). An attempt that
// starts again downloads them first, so that only the models left are solved. A parametric model also writes the
// points done so far as a whole set (partial/<n>/), which the replica uploads and tells, so that admin_api shows it in
// the slide while the rest is calculated.

var checkpointKey = regexp.MustCompile(`^[0-9]{6}\.ckpt$`)

// the bookkeeping of the attempts of a study, in its folder
const attemptsFile = "attempts.json"

// pointCount is how far a study has gone.
type pointCount struct {
	done, total int
}

// studyAttempts is what each attempt found: the attempts in a row that found no new checkpoint.
type studyAttempts struct {
	Stalled int `json:"stalled"`
	Points  int `json:"points"`
}

// resume downloads the checkpoints of the earlier attempts. ok is false when the attempt must not go on: they could
// not be read, or the study has stopped maxStalled times in a row without a new point.
func (r *Runner) resume(ctx context.Context, dir string, job JobMessage, attempt int) (attemptResult, bool) {
	folder := job.folder()
	keys, err := r.store.List(ctx, folder+"points/")
	if err != nil {
		return attemptResult{err: fmt.Errorf("the checkpoints of the job could not be listed: %w", err)}, false
	}
	local := filepath.Join(dir, "points")
	if err := os.MkdirAll(local, 0o700); err != nil {
		return attemptResult{err: err}, false
	}
	n := 0
	for _, key := range keys {
		name := path.Base(key)
		if !checkpointKey.MatchString(name) || path.Dir(key)+"/" != folder+"points/" {
			continue
		}
		if err := r.store.Download(ctx, key, filepath.Join(local, name)); err != nil {
			return attemptResult{err: fmt.Errorf("a checkpoint of the job could not be read: %w", err)}, false
		}
		n++
	}
	// the attempts in a row without a new point
	var a studyAttempts
	data, found, err := r.store.Get(ctx, folder+attemptsFile)
	if err != nil {
		return attemptResult{err: err}, false
	}
	if found && json.Unmarshal(data, &a) != nil {
		a = studyAttempts{}
	}
	if attempt > 1 {
		if n > a.Points {
			a.Stalled = 0
		} else {
			a.Stalled++
		}
	}
	a.Points = n
	if a.Stalled >= maxStalled {
		return attemptResult{stalled: true, failure: fmt.Sprintf("the job was tried %d times in a row without a new point: the replicas stopped while calculating the same one (%d done)", maxStalled, n)}, false
	}
	if data, err = json.Marshal(a); err == nil {
		err = r.store.Put(ctx, folder+attemptsFile, data)
	}
	if err != nil {
		return attemptResult{err: err}, false
	}
	return attemptResult{}, true
}

// uploader sends the checkpoints and the partial sets to the bucket in order, without stopping the reading of the
// process: what the process wrote is never changed after it was told.
type uploader struct {
	r       *Runner
	job     JobMessage
	attempt int
	tasks   chan func()
	wg      sync.WaitGroup
	once    sync.Once
	cases   string // cfd_wind: where its cases go, …/cfd_cache/<key>/
}

func newUploader(r *Runner, job JobMessage, attempt int) *uploader {
	u := &uploader{r: r, job: job, attempt: attempt, tasks: make(chan func(), 256)}
	u.wg.Add(1)
	go func() {
		defer u.wg.Done()
		for task := range u.tasks {
			task()
		}
	}()
	return u
}

// close waits for what was asked.
func (u *uploader) close() {
	u.once.Do(func() { close(u.tasks) })
	u.wg.Wait()
}

// the uploads are not stopped with the job: a checkpoint that reaches the bucket is progress for the next attempt
func (u *uploader) context() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), 10*time.Minute)
}

// checkpoint uploads the checkpoint of a model, file (points/000012.ckpt) in the folder of the attempt dir. One that
// does not reach the bucket is only solved again if the job starts again.
func (u *uploader) checkpoint(dir, file string) {
	if !filepath.IsLocal(file) || path.Dir(file) != "points" || !checkpointKey.MatchString(path.Base(file)) {
		u.r.log.Warn("A checkpoint out of its folder is not uploaded", "job", u.job.JobId, "file", file)
		return
	}
	u.tasks <- func() {
		ctx, cancel := u.context()
		defer cancel()
		if err := u.r.store.Upload(ctx, filepath.Join(dir, filepath.FromSlash(file)), u.job.folder()+file); err != nil {
			u.r.log.Warn("A checkpoint could not be uploaded", "job", u.job.JobId, "file", file, "error", err)
		}
	}
}

// partial uploads the points done so far and tells them; then the folder of the attempt no longer needs them.
func (u *uploader) partial(dir string, p Partial, files []string) {
	if !filepath.IsLocal(p.Folder) || path.Dir(p.Folder) != "partial" {
		u.r.log.Warn("A partial set out of its folder is not uploaded", "job", u.job.JobId, "folder", p.Folder)
		return
	}
	u.tasks <- func() {
		ctx, cancel := u.context()
		defer cancel()
		local := filepath.Join(dir, filepath.FromSlash(p.Folder))
		defer os.RemoveAll(local)
		for _, name := range files {
			if !filepath.IsLocal(name) {
				u.r.log.Warn("A file of a partial set out of its folder", "job", u.job.JobId, "file", name)
				return
			}
			if err := u.r.store.Upload(ctx, filepath.Join(local, filepath.FromSlash(name)), u.job.folder()+p.Folder+"/"+name); err != nil {
				u.r.log.Warn("A partial set could not be uploaded", "job", u.job.JobId, "folder", p.Folder, "error", err)
				return
			}
		}
		u.r.publish(u.job, Event{State: stateProgress, Attempt: u.attempt, Done: p.Done, Total: p.Total, Partial: &p})
	}
}
