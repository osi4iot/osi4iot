package flows_manager

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/osi4iot/fem_go_lib/results"

	"pipelines/common"
	"pipelines/utils"
)

// The FEM models that the pipeline saves in a slide (fem.SaveToSlide) go to the bucket from here, whatever their size, with
// their results already in Parquet. They wait in a folder of the digital twin,
//
//	digitalTwin_<dt>/femIncoming/<Unix time>_<random>/model.glb, results.zip, manifest.json, <set>/*.parquet
//
// until admin_api, which knows whether the slide takes them, puts them in their place (slideFemModel.ts): the model and
// its results change together, and the viewers can read them at once.

const (
	femIncomingFolder = "femIncoming"
	// what a replica that stopped left there goes after this time
	femIncomingLeft = 24 * time.Hour
)

// SaveSlideFemModel: see common.Manager.
func (fm *FlowsManager) SaveSlideFemModel(ctx context.Context, groupId, digitalTwinId string, slideId, fem string, files common.SlideFemFiles) (bool, error) {
	if fm.Admin == nil {
		return false, fmt.Errorf("the platform administration is not available")
	}
	digitalTwin := fm.GetDigitalTwin(digitalTwinId)
	if digitalTwin == nil {
		return false, common.ErrNotFound
	}
	if fm.S3Client == nil || fm.S3BucketName == "" {
		return false, fmt.Errorf("the storage of the platform is not available")
	}
	random := make([]byte, 8)
	if _, err := rand.Read(random); err != nil {
		return false, err
	}
	name := fmt.Sprintf("%d_%s", time.Now().Unix(), hex.EncodeToString(random))
	root := fmt.Sprintf("org_data/org_%s/group_%s/digitalTwin_%s/%s/", digitalTwin.OrgId, groupId, digitalTwinId, femIncomingFolder)
	defer func() {
		// also when the script was stopped meanwhile
		c, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
		defer cancel()
		err := utils.DeleteS3PrefixExcept(c, fm.S3Client, fm.S3BucketName, root, func(key string) bool {
			return keepIncoming(strings.TrimPrefix(key, root), name, time.Now())
		})
		if err != nil {
			fm.log.Errorf("Error deleting the files of a FEM model that was saved: %v", err)
		}
	}()
	paths, err := incomingFiles(files)
	if err != nil {
		return false, err
	}
	for _, path := range paths {
		cacheControl := ""
		if strings.Contains(path, "/") {
			cacheControl = femSetCacheControl
		}
		if err := utils.UploadFileToS3WithContext(ctx, fm.S3Client, fm.S3BucketName, filepath.Join(files.Dir, path), root+name+"/"+path, cacheControl); err != nil {
			return false, err
		}
	}
	return fm.Admin.SaveSlideFemModel(ctx, groupId, digitalTwinId, slideId, fem, files.Version, name)
}

// incomingFiles are the files to upload, by their path in the folder.
func incomingFiles(files common.SlideFemFiles) ([]string, error) {
	entries, err := os.ReadDir(filepath.Join(files.Dir, files.Set))
	if err != nil || files.Set == "" {
		return nil, fmt.Errorf("the results of the model are not ready: %w", err)
	}
	out := []string{common.SlideFemModelFile, results.FemResultsZipFile, results.FemManifest}
	for _, e := range entries {
		out = append(out, files.Set+"/"+e.Name())
	}
	return out, nil
}

// keepIncoming says whether an object of femIncoming (its name in it) stays after the save own: those of the saves that
// may be going on.
func keepIncoming(object, own string, now time.Time) bool {
	folder, _, _ := strings.Cut(object, "/")
	if folder == own {
		return false
	}
	at, _, _ := strings.Cut(folder, "_")
	seconds, err := strconv.ParseInt(at, 10, 64)
	return err == nil && now.Sub(time.Unix(seconds, 0)) < femIncomingLeft
}
