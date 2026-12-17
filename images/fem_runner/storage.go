package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// s3Storage is the bucket of the platform: Garage (an endpoint) or AWS, as pipelines reaches it (utils/s3_bucket.go).
type s3Storage struct {
	client *s3.Client
	bucket string
}

func newS3Storage(ctx context.Context, c AwsS3Config) (*s3Storage, error) {
	region := strings.TrimSpace(c.Region)
	if region == "" {
		region = "us-east-1"
	}
	cfg, err := config.LoadDefaultConfig(ctx, config.WithRegion(region),
		config.WithCredentialsProvider(credentials.NewStaticCredentialsProvider(c.AccessKeyId, c.SecretAccessKey, "")))
	if err != nil {
		return nil, fmt.Errorf("the configuration of S3: %w", err)
	}
	client := s3.NewFromConfig(cfg, func(o *s3.Options) {
		if c.Endpoint != "" {
			o.BaseEndpoint = aws.String(c.Endpoint)
			o.UsePathStyle = true
			// Garage gives the checksum of a multipart upload without AWS's "-N" (see pipelines utils/s3_bucket.go)
			o.ResponseChecksumValidation = aws.ResponseChecksumValidationWhenRequired
			o.RequestChecksumCalculation = aws.RequestChecksumCalculationWhenRequired
		}
	})
	return &s3Storage{client: client, bucket: c.Bucket}, nil
}

func (s *s3Storage) Download(ctx context.Context, key, path string) error {
	out, err := s.client.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(s.bucket), Key: aws.String(key)})
	if err != nil {
		return err
	}
	defer out.Body.Close()
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	if _, err := io.Copy(f, out.Body); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// Upload sends a file in one request, as pipelines does: the files of a set have some 50 MB, and the largest one, the
// .zip of a viewer, at most the 2 GB that a slide admits (a request takes up to 5 GB).
func (s *s3Storage) Upload(ctx context.Context, path, key string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	_, err = s.client.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String(s.bucket), Key: aws.String(key), Body: f,
		ContentLength: aws.Int64(info.Size())})
	return err
}
