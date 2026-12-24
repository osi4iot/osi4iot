package main

import (
	"slices"
	"testing"
)

func TestFemJobSubjects(t *testing.T) {
	if got := FemJobSubjects("g1"); got != "femjob.Group_g1.*" {
		t.Fatalf("FemJobSubjects = %q", got)
	}
	// only fem_runner publishes the events of the jobs, and it reaches no topic of the groups
	p := FemRunnerPermissions()
	if !slices.Contains(p.Pub.Allow, "femjob.>") || slices.Contains(p.Pub.Allow, ">") || slices.Contains(p.Sub.Allow, ">") {
		t.Fatalf("permissions %+v", p)
	}
}

func TestAssetGraphSubject(t *testing.T) {
	if got := AssetGraphSubject("g1"); got != "assetgraph.Group_g1" {
		t.Fatalf("AssetGraphSubject = %q", got)
	}
	// it is not a topic type: members may follow it but not publish there
	if slices.Contains(topicTypeArray, "assetgraph") {
		t.Fatal("assetgraph must not be a topic type")
	}
}
