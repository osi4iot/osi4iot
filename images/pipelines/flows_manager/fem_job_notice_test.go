package flows_manager

import (
	"strings"
	"testing"
)

func TestFemJobNoticeText(t *testing.T) {
	done := FemJobNoticeText(FemJobNotice{JobId: "fj_a1", Kind: "parametric", State: "done", Source: "frontend",
		Slide: "s2", Fem: "fem", CpuSeconds: 780, WallSeconds: 106, PointsDone: 40, PointsTotal: 40, SavedToSlide: true})
	want := "The calculation of a parametric study sent from the viewer is done (40 of 40 points, CPU 13 min, time 2 min). Its results are in slide s2, FEM model fem. (job fj_a1)"
	if done != want {
		t.Errorf("done:\n%s\n%s", done, want)
	}
	failed := FemJobNoticeText(FemJobNotice{JobId: "fj_a2", Kind: "viewer", State: "failed", Source: "agent",
		Slide: "s2", Error: "the stiffness matrix is singular", CpuSeconds: 3, WallSeconds: 4})
	if !strings.Contains(failed, "sent by the assistant failed") || !strings.Contains(failed, "singular.") || strings.Contains(failed, "slide") {
		t.Errorf("failed: %s", failed)
	}
	partial := FemJobNoticeText(FemJobNotice{JobId: "fj_a3", Kind: "parametric", State: "timeout", Source: "frontend",
		Slide: "s2", PointsDone: 8, PointsTotal: 40, WallSeconds: 3600})
	if !strings.Contains(partial, "took longer than allowed") || !strings.Contains(partial, "The points calculated are in slide s2") {
		t.Errorf("timeout: %s", partial)
	}
	saveErr := FemJobNoticeText(FemJobNotice{JobId: "fj_a4", Kind: "viewer", State: "done", Slide: "s1",
		SaveError: "The results could not be saved in the slide: no panel"})
	if !strings.Contains(saveErr, "could not be saved") {
		t.Errorf("save error: %s", saveErr)
	}
}
