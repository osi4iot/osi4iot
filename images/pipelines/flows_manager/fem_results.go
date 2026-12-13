package flows_manager

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"pipelines/common"
	"pipelines/config"
	"pipelines/utils"
)

// FEM results
//
// The FEM results of the 3D model of a slide of a digital twin's Viewer
// arrive as one JSON file in the slide's S3 folder femResJson (each
// slide has its own model and results: admin_api slideModels.ts). The AI agents query them through the fem_results MCP
// server, which reads Parquet with DuckDB. The JSON is turned into Parquet
// ONCE, when the admin API announces a new file (femResults "create"),
// and the Parquet files go to the bucket, next to it:
//
//	org_data/org_<org>/group_<group>/digitalTwin_<dt>/slides/<slideId>/
//	    (or …/slides/<slideId>/frames/<frameId>/ for the model of a frame of
//	    its canvas: the scope "<slideId>:<frameId>")
//	    femResJson/<file>.json                 those of the FEM objects of the scene
//	    femResParquet/metadata.json, <set>/mesh.parquet, <set>/nodal_results_<first>-<last>.parquet,
//	        <set>/elem_results_<first>-<last>.parquet
//	                                           by ranges of steps (utils/femResults.go)
//	    femModels/<name>/femResJson/, femModels/<name>/femResParquet/
//	                                           those of each FEM model (admin_api slideModels.ts)
//
// (a slide "" is the root of the digital twin's folder, where they were
// before slides had models; admin_api moves them to the slides at start)
//
// (admin_api deletes the whole digitalTwin_<dt> folder with the digital
// twin, and moves the folders of older versions at startup: femResFiles
// to femResJson, and the root femResParquet/ is deleted to be converted
// again here.)
//
// where the MCP server reads them directly. Nothing is kept on the
// pipelines' disk, so pipelines stays stateless.
//
// metadata.json is uploaded last and records the JSON's name and date, the
// version of the format and the folder of the set: its presence means the
// set is complete, and comparing it with the JSON tells whether the set is
// current. A new set goes to a folder of its own, and the one it replaces
// stays until the next: who was reading it (an agent, the viewer) goes on.
//
// Every replica receives the admin message; one does the work. The
// others find the set current in the bucket, or the lock in the leader
// KV store taken, and skip it.

// The digital twin's folders of FEM results (see above).
const (
	femResultsJSONFolder    = "femResJson"
	femResultsParquetFolder = "femResParquet"
)

// Environment of the MCP servers the AI agents start (fem_results,
// doc_info): they inherit it from pipelines, so the bucket credentials
// need not be put on a command line.
const (
	mcpS3BucketEnv    = "MCP_S3_BUCKET"
	mcpS3RegionEnv    = "MCP_S3_REGION"
	mcpS3AccessKeyEnv = "MCP_S3_ACCESS_KEY_ID"
	mcpS3SecretEnv    = "MCP_S3_SECRET_ACCESS_KEY"
	mcpS3EndpointEnv  = "MCP_S3_ENDPOINT"
)

// femResultsParquetPrefix is the Parquet folder of the model of a scope
// (admin_api slideModels.ts): a slide ("<slideId>": slides/<slideId>) or
// a frame of its canvas ("<slideId>:<frameId>":
// slides/<slideId>/frames/<frameId>); that of its FEM model fem, or of the
// FEM objects of its scene ("").
func femResultsParquetPrefix(orgId, groupId, digitalTwinId int, slideId, fem string) string {
	base := fmt.Sprintf("org_data/org_%d/group_%d/digitalTwin_%d", orgId, groupId, digitalTwinId)
	if slideId != "" {
		slide, frame, inFrame := strings.Cut(slideId, ":")
		base += "/slides/" + slide
		if inFrame {
			base += "/frames/" + frame
		}
		if fem != "" {
			base += "/femModels/" + fem
		}
	}
	return base + "/" + femResultsParquetFolder
}

// slideIdOf is the slide of an admin message's context ("" none).
func slideIdOf(context map[string]any) string {
	slideId, _ := context["slideId"].(string)
	return slideId
}

// femModelOf is the FEM model of an admin message's context ("": the
// scene's, or not a valid name).
func femModelOf(context map[string]any) string {
	fem, _ := context["femModel"].(string)
	if !common.FemModelName.MatchString(fem) {
		return ""
	}
	return fem
}

// femSources are the models of a slide that have FEM results: the FEM
// objects of its scene (""), then each of its FEM models.
func femSources(m common.SlideModel) []string {
	var out []string
	if m.FemResults > 0 {
		out = append(out, "")
	}
	for _, f := range m.FemModels {
		// (the cross sections saved as models of their own, <fem>--<section>: the agents have their values from
		// fem_solver, and a server for each one would cost them context)
		if f.FemResults > 0 && common.FemModelName.MatchString(f.Name) && !strings.Contains(f.Name, common.SectionSeparator) {
			out = append(out, f.Name)
		}
	}
	return out
}

// exportMcpS3Env makes the bucket settings available to the agents' MCP
// servers (child processes).
func exportMcpS3Env(cfg config.AwsS3Config) {
	region := strings.TrimSpace(cfg.Region)
	if region == "" {
		region = "us-east-1"
	}
	os.Setenv(mcpS3BucketEnv, cfg.Bucket)
	os.Setenv(mcpS3RegionEnv, region)
	os.Setenv(mcpS3AccessKeyEnv, cfg.AccessKeyId)
	os.Setenv(mcpS3SecretEnv, cfg.SecretAccessKey)
	os.Setenv(mcpS3EndpointEnv, strings.TrimSpace(cfg.Endpoint))
}

// FemResultsSets returns the Parquet FEM results of a slide's 3D model
// that are complete, those of the FEM objects of its scene and of each of
// its FEM models, with the version of each set (its metadata.json's ETag
// and date, uploaded last); none when there is no complete set to query.
// slideId "": the first slide, in the order of the layout, that has a
// complete set. The AI agents compare the versions to notice results
// converted, updated or deleted after they started. err: the bucket (or
// the admin API) could not be asked.
func (fm *FlowsManager) FemResultsSets(ctx context.Context, orgId, groupId, digitalTwinId int, slideId string) ([]common.FemResultsSet, error) {
	if fm.S3Client == nil || fm.S3BucketName == "" {
		return nil, nil
	}
	models, err := fm.Admin.GetSlideModels(ctx, groupId, digitalTwinId)
	if err != nil {
		return nil, err
	}
	for _, m := range models {
		if slideId != "" && m.SlideId != slideId {
			continue
		}
		var sets []common.FemResultsSet
		for _, fem := range femSources(m) {
			prefix := femResultsParquetPrefix(orgId, groupId, digitalTwinId, m.SlideId, fem)
			version, err := utils.S3ObjectVersion(ctx, fm.S3Client, fm.S3BucketName, prefix+"/metadata.json")
			if err != nil {
				return nil, err
			}
			if version != "" {
				sets = append(sets, common.FemResultsSet{Model: fem, URI: fmt.Sprintf("s3://%s/%s", fm.S3BucketName, prefix), Version: version})
			}
		}
		if len(sets) > 0 || slideId != "" {
			return sets, nil
		}
	}
	return nil, nil
}

// AddFemResultsInDigitalTwin turns the digital twin's FEM results JSON
// into Parquet in the bucket, unless that is already done. Called on the
// admin API's femResults "create" message.
func (fm *FlowsManager) AddFemResultsInDigitalTwin(ctx context.Context, digitalTwinId int, slideId, fem string) error {
	digitalTwin := fm.GetDigitalTwin(digitalTwinId)
	if digitalTwin == nil {
		return common.ErrNotFound
	}
	// Long (a large mesh takes a while): not in the admin message loop.
	go func() {
		defer common.Survive(fm.log, "FEM results")
		if err := fm.processFemResults(context.WithoutCancel(ctx), digitalTwin, slideId, fem); err != nil {
			fm.log.Errorf("FEM results of digital twin %d (slide %q, FEM model %q): %v", digitalTwinId, slideId, fem, err)
		}
	}()
	return nil
}

// AddFemResultsInDigitalTwins runs at startup and only CHECKS: it turns a
// digital twin's JSON into Parquet only when the bucket has no current
// Parquet set for it — FEM results uploaded before this version, or a
// conversion that failed. Normally it finds every set current and does
// nothing. Done by replica 1 only, in the background.
func (fm *FlowsManager) AddFemResultsInDigitalTwins(ctx context.Context) error {
	if fm.ReplicaIndex != 1 {
		return nil
	}
	digitalTwins := fm.GetDigitalTwins()
	go func() {
		defer common.Survive(fm.log, "FEM results")
		bg := context.WithoutCancel(ctx)
		for _, dt := range digitalTwins {
			models, err := fm.Admin.GetSlideModels(bg, dt.GroupId, dt.Id)
			if err != nil {
				fm.log.Errorf("FEM results of digital twin %d: the slides with 3D models could not be read: %v", dt.Id, err)
				continue
			}
			for _, m := range models {
				for _, fem := range femSources(m) {
					if err := fm.processFemResults(bg, dt, m.SlideId, fem); err != nil {
						fm.log.Errorf("FEM results of digital twin %d (slide %q, FEM model %q): %v", dt.Id, m.SlideId, fem, err)
					}
				}
			}
		}
	}()
	return nil
}

// DeleteFemResultsInDigitalTwin removes the digital twin's Parquet FEM
// results from the bucket. Idempotent: every replica may do it.
func (fm *FlowsManager) DeleteFemResultsInDigitalTwin(digitalTwinId int, slideId, fem string) error {
	digitalTwin := fm.GetDigitalTwin(digitalTwinId)
	if digitalTwin == nil {
		return common.ErrNotFound
	}
	ctx := context.Background()
	if fem != "" {
		fm.forgetSlideModel(ctx, digitalTwin, slideId, fem)
	}
	return fm.deleteFemResultsParquet(ctx, digitalTwin, slideId, fem)
}

// forgetSlideModel forgets the version that fem.SaveToSlide saved last in a FEM model that was removed: the
// same model is saved again, and not taken as unchanged. The saves left are kept.
func (fm *FlowsManager) forgetSlideModel(ctx context.Context, dt *common.DigitalTwin, slideId, fem string) {
	org := fm.GetOrg(dt.OrgId)
	if dt.KvStore == nil || org == nil || slideId == "" {
		return
	}
	key := common.FemSlideKey(org.OrgHash, dt.DigitalTwinUid, slideId, fem)
	_, err := dt.KvStore.Modify(ctx, key, func(current []byte) ([]byte, bool, error) {
		return common.ForgetFemSlideVersion(current)
	})
	if err != nil {
		fm.log.Errorf("Error forgetting the 3D model of the slide %s of the digital twin %d: %v", slideId, dt.Id, err)
	}
}

func (fm *FlowsManager) deleteFemResultsParquet(ctx context.Context, dt *common.DigitalTwin, slideId, fem string) error {
	if fm.S3Client == nil || fm.S3BucketName == "" {
		return nil
	}
	prefix := femResultsParquetPrefix(dt.OrgId, dt.GroupId, dt.Id, slideId, fem) + "/"
	if err := utils.DeleteS3Prefix(ctx, fm.S3Client, fm.S3BucketName, prefix); err != nil {
		return fmt.Errorf("error deleting the Parquet FEM results: %w", err)
	}
	return nil
}

func (fm *FlowsManager) processFemResults(ctx context.Context, dt *common.DigitalTwin, slideId, fem string) error {
	if fm.S3Client == nil || fm.S3BucketName == "" {
		return fmt.Errorf("no S3 client")
	}
	infos := fm.Admin.GetS3DigitalTwinFolderInfo(ctx, dt.GroupId, dt.Id, femResultsJSONFolder, slideId, fem)
	if len(infos) == 0 {
		return nil // no FEM results
	}
	fileName := filepath.Base(infos[0].FileName)
	lastModified := infos[0].LastModified
	prefix := femResultsParquetPrefix(dt.OrgId, dt.GroupId, dt.Id, slideId, fem)

	if fm.femResultsCurrent(ctx, prefix, fileName, lastModified) {
		return nil
	}

	release, ok := fm.lockFemResults(ctx, dt.Id, slideId, fem)
	if !ok {
		return nil // another replica is converting it
	}
	defer release()
	// Checked again under the lock: the replica that held it may just
	// have finished.
	if fm.femResultsCurrent(ctx, prefix, fileName, lastModified) {
		return nil
	}

	start := time.Now()
	fm.log.Infof("Converting FEM results %s of digital twin %d (slide %q, FEM model %q) to Parquet", fileName, dt.Id, slideId, fem)

	tmpDir, err := os.MkdirTemp("", fmt.Sprintf("femres_dt_%d_%s_%s_", dt.Id, strings.ReplaceAll(slideId, ":", "_"), fem))
	if err != nil {
		return fmt.Errorf("error creating a temporary directory: %w", err)
	}
	defer os.RemoveAll(tmpDir)

	data, err := fm.Admin.DownloadDigitalTwinFile(ctx, dt.GroupId, dt.Id, femResultsJSONFolder, fileName, slideId, fem)
	if err != nil {
		return fmt.Errorf("error downloading %s: %w", fileName, err)
	}
	jsonPath := filepath.Join(tmpDir, fileName)
	if err := os.WriteFile(jsonPath, data, 0o600); err != nil {
		return fmt.Errorf("error writing %s: %w", jsonPath, err)
	}
	data = nil

	parquetDir := filepath.Join(tmpDir, "parquet")
	processor := utils.NewFemResultsProcessor(parquetDir, fileName, lastModified)
	if err := processor.ProcessJSONFile(jsonPath); err != nil {
		return fmt.Errorf("error converting %s: %w", fileName, err)
	}
	_ = os.Remove(jsonPath)

	// the set that this one replaces
	old, _, err := utils.GetS3Object(ctx, fm.S3Client, fm.S3BucketName, prefix+"/metadata.json")
	if err != nil {
		return err
	}
	metadata, err := os.ReadFile(filepath.Join(parquetDir, "metadata.json"))
	if err != nil {
		return fmt.Errorf("error reading the metadata: %w", err)
	}
	set := utils.FemResultsPath(metadata)
	if err := fm.uploadFemResultsParquet(ctx, parquetDir, set, prefix); err != nil {
		return err
	}
	keep := func(key string) bool {
		return keepFemResultsObject(strings.TrimPrefix(key, prefix+"/"), set, utils.FemResultsPath(old))
	}
	if err := utils.DeleteS3PrefixExcept(ctx, fm.S3Client, fm.S3BucketName, prefix+"/", keep); err != nil {
		// the new set is complete: what is left goes with the next
		fm.log.Errorf("Error deleting the older Parquet FEM results: %v", err)
	}

	fm.log.Infof("FEM results of digital twin %d converted and uploaded to s3://%s/%s (took %v)",
		dt.Id, fm.S3BucketName, prefix, time.Since(start).Round(time.Millisecond))
	return nil
}

// keepFemResultsObject says whether an object of femResParquet (its name
// in it) stays when a set replaces another: the metadata and both sets.
func keepFemResultsObject(name, set, old string) bool {
	folder, _, inFolder := strings.Cut(name, "/")
	if !inFolder {
		return name == "metadata.json"
	}
	return folder == set || folder == old
}

// uploadFemResultsParquet uploads the Parquet files of a set, then
// metadata.json: the marker that the set is complete.
func (fm *FlowsManager) uploadFemResultsParquet(ctx context.Context, dir, set, prefix string) error {
	entries, err := os.ReadDir(filepath.Join(dir, set))
	if err != nil {
		return fmt.Errorf("error reading %s: %w", dir, err)
	}
	var names []string
	for _, e := range entries {
		names = append(names, set+"/"+e.Name())
	}
	names = append(names, "metadata.json")
	for _, name := range names {
		// The files of a set never change (a new one has another folder):
		// the browsers that read them keep them.
		cacheControl := "private, max-age=86400, immutable"
		if name == "metadata.json" {
			cacheControl = ""
		}
		if err := utils.UploadFileToS3WithContext(ctx, fm.S3Client, fm.S3BucketName,
			filepath.Join(dir, name), prefix+"/"+name, cacheControl); err != nil {
			return err
		}
	}
	return nil
}

func (fm *FlowsManager) femResultsCurrent(ctx context.Context, prefix, fileName, lastModified string) bool {
	meta, found, err := utils.GetS3Object(ctx, fm.S3Client, fm.S3BucketName, prefix+"/metadata.json")
	if err != nil {
		fm.log.Errorf("%v", err)
		return false
	}
	return found && utils.FemResultsMetadataMatches(meta, fileName, lastModified)
}

// lockFemResults takes the digital twin's conversion lock in the leader
// KV store. ok is false when another replica holds it. Without a KV store
// (a single process in local mode) it always succeeds.
func (fm *FlowsManager) lockFemResults(ctx context.Context, digitalTwinId int, slideId, fem string) (release func(), ok bool) {
	kv := fm.GetLeaderKvStore()
	if kv == nil {
		return func() {}, true
	}
	key := "femres_dt_" + strconv.Itoa(digitalTwinId)
	if slideId != "" {
		// the keys of a KV store take no ":" (a frame's scope)
		key += "_" + strings.ReplaceAll(slideId, ":", ".")
	}
	if fem != "" {
		key += ".fem_" + fem
	}
	if _, err := kv.Create(ctx, key, []byte(strconv.Itoa(fm.ReplicaIndex))); err != nil {
		return nil, false
	}
	return func() { _ = kv.Delete(context.Background(), key) }, true
}
