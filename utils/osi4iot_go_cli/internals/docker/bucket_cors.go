package docker

import (
	"context"
	"errors"
	"fmt"
	"reflect"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	s3types "github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
)

// The Viewer reads large files (FEM results) straight from the bucket,
// with presigned URLs of admin_api. An AWS bucket is another origin than
// the platform's pages, so the browser asks it for permission (CORS): that
// is a setting of the bucket, which admin_api has no reason to touch.
//
// With Garage there is nothing to do here: the bucket is reached at the
// platform's own domain (services.GarageClientLabels).

// browserCORSRuleID marks the rule of the platform among those of the
// bucket, which may have others.
const browserCORSRuleID = "osi4iot-browser-read"

// browserCORSRule lets the pages of some origins read objects, whole or in
// part. It opens nothing by itself: a request still needs its signature.
func browserCORSRule(origins []string) s3types.CORSRule {
	return s3types.CORSRule{
		ID:             aws.String(browserCORSRuleID),
		AllowedOrigins: origins,
		AllowedMethods: []string{"GET", "HEAD"},
		AllowedHeaders: []string{"range"},
		// What a reader of Parquet files needs to see of the answers.
		ExposeHeaders: []string{"Content-Range", "Content-Length", "ETag"},
		MaxAgeSeconds: aws.Int32(3600),
	}
}

// withCORSRule puts rule in the place of the one with its ID, or after the
// others, and reports whether that changes anything.
func withCORSRule(rules []s3types.CORSRule, rule s3types.CORSRule) ([]s3types.CORSRule, bool) {
	out := append([]s3types.CORSRule{}, rules...)
	for i := range out {
		if aws.ToString(out[i].ID) == aws.ToString(rule.ID) {
			if reflect.DeepEqual(out[i], rule) {
				return out, false
			}
			out[i] = rule
			return out, true
		}
	}
	return append(out, rule), true
}

// EnsureBrowserAccess lets the pages of those origins read the bucket, and
// reports whether it had to change its settings. Nothing to do with Garage.
func (p *PlatformS3) EnsureBrowserAccess(ctx context.Context, origins []string) (bool, error) {
	source, ok := p.source.(*awsSource)
	if !ok {
		return false, nil
	}
	return source.ensureCORS(ctx, p.bucket, browserCORSRule(origins))
}

func (a *awsSource) ensureCORS(ctx context.Context, bucket string, rule s3types.CORSRule) (bool, error) {
	var rules []s3types.CORSRule
	current, err := a.cli.GetBucketCors(ctx, &s3.GetBucketCorsInput{Bucket: aws.String(bucket)})
	var apiErr smithy.APIError
	switch {
	case err == nil:
		rules = current.CORSRules
	case errors.As(err, &apiErr) && apiErr.ErrorCode() == "NoSuchCORSConfiguration":
	default:
		// Not written over: there may be rules that could not be read.
		return false, corsError(bucket, "reading", err)
	}

	rules, changed := withCORSRule(rules, rule)
	if !changed {
		return false, nil
	}
	if _, err := a.cli.PutBucketCors(ctx, &s3.PutBucketCorsInput{
		Bucket:            aws.String(bucket),
		CORSConfiguration: &s3types.CORSConfiguration{CORSRules: rules},
	}); err != nil {
		return false, corsError(bucket, "changing", err)
	}
	return true, nil
}

func corsError(bucket, doing string, err error) error {
	return fmt.Errorf("error %s the CORS rules of the bucket '%s' (it needs s3:GetBucketCORS and "+
		"s3:PutBucketCORS on arn:aws:s3:::%s): %w", doing, bucket, bucket, err)
}
