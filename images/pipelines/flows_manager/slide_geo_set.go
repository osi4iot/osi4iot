package flows_manager

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io/fs"
	"path/filepath"
	"strings"
	"time"

	"pipelines/geo"
	"pipelines/utils"
)

// The geo sets that the pipeline saves in a slide (geo.SaveToSlide, the Weather node) go to the bucket from here, as the
// FEM models (slide_fem_model.go): they wait in a folder of the digital twin,
//
//	digitalTwin_<dt>/geoIncoming/<Unix time>_<random>/manifest.json, set_<version>/steps_*.parquet
//
// until admin_api, which knows whether the slide is there, puts them in slides/<slide>/geo/<name>/ (geoSets.ts).

const geoIncomingFolder = "geoIncoming"

// SaveSlideGeoSet: see common.Manager.
func (fm *FlowsManager) SaveSlideGeoSet(ctx context.Context, groupId, digitalTwinId string, slideId, name, version, dir string) (bool, error) {
	if fm.Admin == nil {
		return false, fmt.Errorf("the platform administration is not available")
	}
	digitalTwin := fm.GetDigitalTwin(digitalTwinId)
	if digitalTwin == nil {
		return false, fmt.Errorf("the digital twin %s is not known", digitalTwinId)
	}
	if fm.S3Client == nil || fm.S3BucketName == "" {
		return false, fmt.Errorf("the storage of the platform is not available")
	}
	random := make([]byte, 8)
	if _, err := rand.Read(random); err != nil {
		return false, err
	}
	incoming := fmt.Sprintf("%d_%s", time.Now().Unix(), hex.EncodeToString(random))
	root := fmt.Sprintf("org_data/org_%s/group_%s/digitalTwin_%s/%s/", digitalTwin.OrgId, groupId, digitalTwinId, geoIncomingFolder)
	defer func() {
		// also when the script was stopped meanwhile; and what a replica that stopped left
		c, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
		defer cancel()
		err := utils.DeleteS3PrefixExcept(c, fm.S3Client, fm.S3BucketName, root, func(key string) bool {
			return keepIncoming(strings.TrimPrefix(key, root), incoming, time.Now())
		})
		if err != nil {
			fm.log.Errorf("Error deleting the files of a geo set that was saved: %v", err)
		}
	}()
	var paths []string
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		if folder, file, inside := strings.Cut(rel, "/"); rel != geo.ManifestFile && (!inside || !strings.HasPrefix(folder, "set_") || !geo.IsSetFile(file)) {
			return fmt.Errorf("%s is not a file of a geo set", rel)
		}
		paths = append(paths, rel)
		return nil
	})
	if err != nil {
		return false, err
	}
	for _, path := range paths {
		cacheControl := ""
		if path != geo.ManifestFile {
			// the files of a version never change
			cacheControl = femSetCacheControl
		}
		if err := utils.UploadFileToS3WithContext(ctx, fm.S3Client, fm.S3BucketName, filepath.Join(dir, path), root+incoming+"/"+path, cacheControl); err != nil {
			return false, err
		}
	}
	return fm.Admin.SaveSlideGeoSet(ctx, groupId, digitalTwinId, slideId, name, version, incoming)
}

// RemoveSlideGeoSet: see common.Manager.
func (fm *FlowsManager) RemoveSlideGeoSet(ctx context.Context, groupId, digitalTwinId string, slideId, name string) (bool, error) {
	if fm.Admin == nil {
		return false, fmt.Errorf("the platform administration is not available")
	}
	return fm.Admin.RemoveSlideGeoSet(ctx, groupId, digitalTwinId, slideId, name)
}
