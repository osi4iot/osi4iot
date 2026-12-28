package flows_manager

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"strconv"
	"time"

	"pipelines/basemaps"
	"pipelines/common"
	"pipelines/utils"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/nats-io/nats.go"
)

// The base maps that the administrators of the accounts ask for (basemaps/service.go): admin_api leaves each job in the
// bucket and says it on baseMapJobSubject, which only saves the wait: the jobs are also looked for every baseMapSweep.
const (
	baseMapJobSubject = "base_map_job" // admin_api baseMapJobs.ts BASE_MAP_JOB_SUBJECT
	baseMapSweep      = 2 * time.Minute
)

type bucketStore struct {
	client *s3.Client
	bucket string
}

func (b bucketStore) List(ctx context.Context, prefix string) ([]string, error) {
	var keys []string
	pages := s3.NewListObjectsV2Paginator(b.client, &s3.ListObjectsV2Input{Bucket: aws.String(b.bucket), Prefix: aws.String(prefix)})
	for pages.HasMorePages() {
		page, err := pages.NextPage(ctx)
		if err != nil {
			return nil, err
		}
		for _, o := range page.Contents {
			keys = append(keys, aws.ToString(o.Key))
		}
	}
	return keys, nil
}

func (b bucketStore) Get(ctx context.Context, key string) ([]byte, bool, error) {
	return utils.GetS3Object(ctx, b.client, b.bucket, key)
}

func (b bucketStore) Put(ctx context.Context, key string, data []byte) error {
	_, err := b.client.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String(b.bucket), Key: aws.String(key), Body: bytes.NewReader(data)})
	return err
}

func (b bucketStore) PutFile(ctx context.Context, key, path string) error {
	return utils.UploadFileToS3WithContext(ctx, b.client, b.bucket, path, key, "")
}

func (b bucketStore) Delete(ctx context.Context, key string) error {
	_, err := b.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(b.bucket), Key: aws.String(key)})
	return err
}

// StartBaseMaps makes the maps asked for until ctx ends.
func (fm *FlowsManager) StartBaseMaps(ctx context.Context) {
	service := &basemaps.Service{
		Store: bucketStore{fm.S3Client, fm.S3BucketName},
		Owner: fmt.Sprintf("%d-%d-%d", fm.ShardIndex, fm.ReplicaIndex, time.Now().UnixNano()),
		Lock:  fm.lockBaseMap,
		Warnf: fm.log.Warnf,
		Beat:  5 * time.Second,
		Stale: 2 * time.Minute,
	}
	wake := make(chan struct{}, 1)
	// (every replica: the one that is busy with a map leaves the next one to another)
	sub, err := fm.Nats.Subscribe(baseMapJobSubject, func(*nats.Msg) {
		select {
		case wake <- struct{}{}:
		default:
		}
	})
	if err != nil {
		fm.log.Warnf("The base maps asked for are only looked for every %s: %v", baseMapSweep, err)
	}
	go func() {
		ticker := time.NewTicker(baseMapSweep)
		defer ticker.Stop()
		for {
			func() {
				defer common.Survive(fm.log, "base maps")
				service.Pending(ctx)
			}()
			select {
			case <-ctx.Done():
				if sub != nil {
					_ = sub.Unsubscribe()
				}
				return
			case <-wake:
			case <-ticker.C:
			}
		}
	}()
}

func (fm *FlowsManager) lockBaseMap(ctx context.Context, jobKey string) (release func(), ok bool) {
	kv := fm.GetLeaderKvStore()
	if kv == nil {
		return func() {}, true
	}
	sum := sha1.Sum([]byte(jobKey))
	key := "basemap_" + hex.EncodeToString(sum[:10])
	if _, err := kv.Create(ctx, key, []byte(strconv.Itoa(fm.ReplicaIndex))); err != nil {
		return nil, false
	}
	return func() { _ = kv.Delete(context.Background(), key) }, true
}
