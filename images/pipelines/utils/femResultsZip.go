package utils

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// The .zip of FEM results. Either the two text files of GiD (<project>.post.msh and <project>.post.res), which the viewer
// puts together when they are chosen, so that they arrive at once and are one version; or a set of Parquet files with
// their manifest.json (femResultsSet.go).

// what the files of a .zip may take once decompressed: a .zip of a few MB can say that it has any size
const femZipMaxBytes = 8 << 30

// Process writes the Parquet files of a file of results, by its name: the JSON or the .zip. workDir is where a .zip is
// decompressed.
func (fr *FemResultsProcessor) Process(path, workDir string) error {
	if !strings.EqualFold(filepath.Ext(path), ".zip") {
		return fr.ProcessJSONFile(path)
	}
	return fr.processZip(path, workDir, femZipMaxBytes)
}

func (fr *FemResultsProcessor) processZip(zipPath, workDir string, maxBytes int64) error {
	archive, err := zip.OpenReader(zipPath)
	if err != nil {
		return fmt.Errorf("%s is not a valid .zip: %w", filepath.Base(zipPath), err)
	}
	defer archive.Close()
	for _, f := range archive.File {
		if entryName(f) == FemManifest {
			return fr.processSet(archive.File, workDir, maxBytes)
		}
	}
	var msh, res *zip.File
	for _, f := range archive.File {
		name := strings.ToLower(entryName(f))
		var into **zip.File
		switch {
		case strings.HasSuffix(name, ".post.msh"):
			into = &msh
		case strings.HasSuffix(name, ".post.res"):
			into = &res
		case strings.HasSuffix(name, ".post.bin"), strings.HasSuffix(name, ".post.h5"):
			return fmt.Errorf("%s is a binary file of GiD: export the results as text (.post.msh and .post.res)", path.Base(f.Name))
		default:
			continue
		}
		if *into != nil {
			return fmt.Errorf("the .zip has results of several projects (%s and %s): load each one apart", path.Base((*into).Name), path.Base(f.Name))
		}
		*into = f
	}
	if msh == nil || res == nil {
		return errors.New("the .zip has no results: it must have the two files of GiD, <project>.post.msh and <project>.post.res, or manifest.json and its Parquet files")
	}
	var paths []string
	for _, f := range []*zip.File{msh, res} {
		// (the name of the project is in the messages)
		p := filepath.Join(workDir, entryName(f))
		n, err := extract(f, p, maxBytes)
		if err != nil {
			return err
		}
		maxBytes -= n
		paths = append(paths, p)
	}
	return fr.ProcessGiDFiles(paths[0], paths[1])
}

// entryName is the name of a file of a .zip without its folders, which may say that it goes anywhere; "" for a folder, and
// for what the systems add.
func entryName(f *zip.File) string {
	name := path.Base(strings.ReplaceAll(f.Name, `\`, "/"))
	if f.FileInfo().IsDir() || strings.HasPrefix(name, ".") || strings.HasPrefix(f.Name, "__MACOSX/") {
		return ""
	}
	return name
}

// extract decompresses a file, of at most limit bytes
func extract(f *zip.File, to string, limit int64) (int64, error) {
	in, err := f.Open()
	if err != nil {
		return 0, fmt.Errorf("%s: %w", f.Name, err)
	}
	defer in.Close()
	out, err := os.OpenFile(to, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return 0, err
	}
	defer out.Close()
	n, err := io.Copy(out, io.LimitReader(in, limit+1))
	if err != nil {
		return n, fmt.Errorf("%s: %w", f.Name, err)
	}
	if n > limit {
		return n, fmt.Errorf("%s is too big once decompressed", f.Name)
	}
	return n, out.Close()
}
