package flows_manager

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"

	"pipelines/utils"

	"github.com/nats-io/nats.go"
)

// The end of a FEM job in the chat of who launched it (docs/fem_runner.md, 9.4): admin_api publishes it on
// femJobNoticeSubject when a job sent from the viewer or by an AI agent ends, and one replica (a queue group) writes it
// in the user's conversation with the digital twin, as a message of the assistant, and shows it in the user's open
// viewers (their inbox of the llm2sim topic). The AI agent then knows it too.
const (
	femJobNoticeSubject = "femjob_notice" // admin_api femJobEvents.ts FEM_JOB_NOTICE_SUBJECT
	femJobNoticeQueue   = "pipelines_femjob_notice"
)

// FemJobNotice is what admin_api tells of a job that ended.
type FemJobNotice struct {
	JobId         string  `json:"jobId"`
	Kind          string  `json:"kind"`
	State         string  `json:"state"`
	Source        string  `json:"source"`
	UserName      string  `json:"userName"`
	GroupId       string  `json:"groupId"`
	DigitalTwinId string  `json:"digitalTwinId"`
	Slide         string  `json:"slide"`
	Fem           string  `json:"fem"`
	CpuSeconds    float64 `json:"cpuSeconds"`
	WallSeconds   float64 `json:"wallSeconds"`
	Error         string  `json:"error"`
	PointsDone    int     `json:"pointsDone"`
	PointsTotal   int     `json:"pointsTotal"`
	SavedToSlide  bool    `json:"savedToSlide"`
	SaveError     string  `json:"saveError"`
}

var femJobKindText = map[string]string{
	"viewer":     "of a FEM model",
	"solve":      "of a FEM model (solve)",
	"parametric": "of a parametric study",
	"reduced":    "of a reduced order model",
	"flood":      "of a flood",
	"wind":       "of the wind over the terrain",
}

var femJobSourceText = map[string]string{"frontend": "from the viewer", "agent": "by the assistant"}

func femDuration(seconds float64) string {
	switch {
	case seconds < 90:
		return fmt.Sprintf("%d s", int(math.Round(seconds)))
	case seconds < 5400:
		return fmt.Sprintf("%d min", int(math.Round(seconds/60)))
	default:
		return fmt.Sprintf("%.1f h", seconds/3600)
	}
}

// FemJobNoticeText is the text of the notice.
func FemJobNoticeText(n FemJobNotice) string {
	what := strings.TrimSpace(fmt.Sprintf("The calculation %s sent %s", femJobKindText[n.Kind], femJobSourceText[n.Source]))
	var b strings.Builder
	switch n.State {
	case "done":
		b.WriteString(what + " is done")
	case "failed":
		b.WriteString(what + " failed")
	case "cancelled":
		b.WriteString(what + " was cancelled")
	case "timeout":
		b.WriteString(what + " took longer than allowed and was stopped")
	default:
		b.WriteString(what + " ended: " + n.State)
	}
	details := []string{}
	if n.PointsTotal > 0 {
		details = append(details, fmt.Sprintf("%d of %d points", n.PointsDone, n.PointsTotal))
	}
	details = append(details, "CPU "+femDuration(n.CpuSeconds), "time "+femDuration(n.WallSeconds))
	b.WriteString(" (" + strings.Join(details, ", ") + ").")
	if n.Error != "" && n.State != "done" {
		b.WriteString(" " + strings.TrimSuffix(n.Error, ".") + ".")
	}
	where := n.Slide
	if where != "" && n.Fem != "" {
		where += ", FEM model " + n.Fem
	}
	switch {
	case n.SaveError != "":
		b.WriteString(" " + strings.TrimSuffix(n.SaveError, ".") + ".")
	case where != "" && n.State == "done" && n.SavedToSlide:
		b.WriteString(" Its results are in slide " + where + ".")
	case where != "" && n.State != "done" && n.PointsDone > 0:
		b.WriteString(" The points calculated are in slide " + where + ".")
	}
	b.WriteString(" (job " + n.JobId + ")")
	return b.String()
}

// StartFemJobNotices writes the notices in the chats until ctx ends.
func (fm *FlowsManager) StartFemJobNotices(ctx context.Context) {
	sub, err := fm.NatsQueueSubscribe(femJobNoticeSubject, femJobNoticeQueue, func(msg *nats.Msg) {
		var n FemJobNotice
		if err := json.Unmarshal(msg.Data, &n); err != nil || n.UserName == "" || n.DigitalTwinId == "" {
			return
		}
		noticeCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		if err := fm.femJobNotice(noticeCtx, n); err != nil {
			fm.log.Warnf("The end of the FEM job %s is not told in the chat of %s: %v", n.JobId, n.UserName, err)
		}
	})
	if err != nil {
		fm.log.Errorf("The ends of the FEM jobs are not told in the chats: %v", err)
		return
	}
	go func() {
		<-ctx.Done()
		_ = sub.Unsubscribe()
	}()
}

func (fm *FlowsManager) femJobNotice(ctx context.Context, n FemJobNotice) error {
	dt := fm.GetDigitalTwin(n.DigitalTwinId)
	if dt == nil || dt.GroupId != n.GroupId {
		return fmt.Errorf("the digital twin %s is not known", n.DigitalTwinId)
	}
	org := fm.GetOrg(dt.OrgId)
	kv := fm.GetDigitalTwinKvStore(dt.Id)
	llm2sim := fm.dtSubject(dt, "llm2sim")
	if org == nil || kv == nil || llm2sim == "" {
		return fmt.Errorf("the digital twin %s has no chat", dt.Id)
	}
	text := FemJobNoticeText(n)
	err := utils.SaveChatMessages(ctx, fm.log, kv, n.UserName, org.OrgHash, dt.DigitalTwinUid, fm.GetMaxChatMessagesPerUser(),
		[]utils.StoredMessage{{Role: "assistant", Content: text}}, nil, nil)
	if err != nil {
		return err
	}
	data, _ := json.Marshal(map[string]any{"message": text})
	return fm.NatsPublish(utils.UserInboxSubject(n.UserName, llm2sim), data)
}
