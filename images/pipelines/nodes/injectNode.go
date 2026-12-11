package nodes

import (
	"context"
	"encoding/json"
	"fmt"
	"pipelines/common"
	"pipelines/logger"
	"pipelines/message"
	"pipelines/utils"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/nats-io/nats.go"
)

// injectTopicRef is the digital twin topic shared by all its Inject nodes.
const injectTopicRef = "inject"

// injectNodeHeader carries the UID of the Inject node a message on the
// shared inject topic is meant for; each node only takes its own.
const injectNodeHeader = "Inject-Node"

type InjectNode struct {
	BaseNode
	TopicIn              string
	Repeat               string  // none, interval, interval_between_times, interval_at_specific_time
	Every                float64 // interval time in seconds
	StartTime            string  // HH:MM format for interval_between_times
	EndTime              string  // HH:MM format for interval_between_times
	SpecificTime         string  // HH:MM format for interval_at_specific_time
	DaysOfWeek           []int   // days of the week for specific times (0=Sunday, 6=Saturday)
	Timezone             string  // timezone for time-based intervals
	InjectionType        string
	Json                 map[string]any
	MsgChan              chan common.Message
	isCurrentlyLeader    bool
	leadershipMutex      sync.RWMutex
	periodicTaskCancel   context.CancelFunc
	periodicListenCancel context.CancelFunc
}

func CreateInjectNode(node common.NodeData, fm common.Manager, p common.Pipeline) (*InjectNode, error) {
	// All Inject nodes listen on the digital twin's single inject topic
	topic := fm.GetTopicByTopicRef(p.GetAssetId(), p.GetDigitalTwinId(), injectTopicRef)
	if topic == nil {
		fm.Log().Errorf("InjectNode %s: topic %s not found", node.NodeUid, injectTopicRef)
		return nil, fmt.Errorf("topic %s not found", injectTopicRef)
	}
	topicIn := utils.TopicToNatsSubject(topic.TopicType, topic.GroupUid, topic.TopicUid)

	repeat, ok := node.Settings["repeat"].(string)
	if !ok || repeat == "" {
		fm.Log().Errorf("InjectNode %s: 'repeat' setting is required", node.NodeUid)
		return nil, fmt.Errorf("repeat setting is required")
	}

	validRepeats := []string{"none", "interval", "interval_between_times", "interval_at_specific_time"}
	if !slices.Contains(validRepeats, repeat) {
		fm.Log().Errorf("InjectNode %s: 'repeat' setting must be one of: %v", node.NodeUid, validRepeats)
		return nil, fmt.Errorf("invalid repeat setting: %s", repeat)
	}

	var every float64
	var startTime, endTime string
	var specificTime string
	var daysOfWeek []int
	timezone := "Europe/Madrid"
	if tz, ok := node.Settings["timezone"].(string); ok && tz != "" {
		timezone = tz
	}

	// Validate settings based on repeat type
	switch repeat {
	case "interval", "interval_between_times":
		every, ok = node.Settings["every"].(float64)
		if !ok || every == 0 {
			fm.Log().Errorf("InjectNode %s: 'every' setting is required for repeat '%s'", node.NodeUid, repeat)
			return nil, fmt.Errorf("every setting is required for repeat '%s'", repeat)
		}

		if repeat == "interval_between_times" {
			startTime, ok = node.Settings["startTime"].(string)
			if !ok || startTime == "" {
				fm.Log().Errorf("InjectNode %s: 'startTime' setting is required for repeat 'interval_between_times'", node.NodeUid)
				return nil, fmt.Errorf("startTime setting is required for repeat 'interval_between_times'")
			}
			if err := validateTimeFormat(startTime); err != nil {
				fm.Log().Errorf("InjectNode %s: invalid startTime format: %s", node.NodeUid, err)
				return nil, fmt.Errorf("invalid startTime format: %w", err)
			}

			endTime, ok = node.Settings["endTime"].(string)
			if !ok || endTime == "" {
				fm.Log().Errorf("InjectNode %s: 'endTime' setting is required for repeat 'interval_between_times'", node.NodeUid)
				return nil, fmt.Errorf("endTime setting is required for repeat 'interval_between_times'")
			}
			if err := validateTimeFormat(endTime); err != nil {
				fm.Log().Errorf("InjectNode %s: invalid endTime format: %s", node.NodeUid, err)
				return nil, fmt.Errorf("invalid endTime format: %w", err)
			}

			if !isTimeAfter(endTime, startTime) {
				fm.Log().Errorf("InjectNode %s: endTime must be after startTime", node.NodeUid)
				return nil, fmt.Errorf("endTime must be after startTime")
			}

			var err error
			daysOfWeek, err = readDaysOfWeek(node)
			if err != nil {
				fm.Log().Errorf("InjectNode %s: %s", node.NodeUid, err)
				return nil, err
			}
		}

	case "interval_at_specific_time":
		specificTime, ok = node.Settings["specificTime"].(string)
		if !ok || specificTime == "" {
			fm.Log().Errorf("InjectNode %s: 'specificTime' setting is required for repeat 'interval_at_specific_time'", node.NodeUid)
			return nil, fmt.Errorf("specificTime setting is required for repeat 'interval_at_specific_time'")
		}

		timeStr := specificTime
		if err := validateTimeFormat(timeStr); err != nil {
			fm.Log().Errorf("InjectNode %s: invalid specificTime format %s: %s", node.NodeUid, timeStr, err)
			return nil, fmt.Errorf("invalid specificTime format %s: %w", timeStr, err)
		}
		specificTime = timeStr
	}

	var injectionType string
	injectionType, ok = node.Settings["injectionType"].(string)
	if !ok || injectionType == "" {
		fm.Log().Errorf("InjectNode %s: 'injectionType' setting is required", node.NodeUid)
		return nil, fmt.Errorf("injectionType setting is required")
	}

	if injectionType != "Timestamp" && injectionType != "JSON" && injectionType != "File" {
		fm.Log().Errorf("InjectNode %s: 'injectionType' must be 'Timestamp', 'JSON' or 'File'", node.NodeUid)
		return nil, fmt.Errorf("invalid injectionType: %s. It must be 'Timestamp', 'JSON' or 'File'", injectionType)
	}
	// A file (an image, the frames of a video, an audio clip) is sent by the
	// browser from the node's button: there is nothing to repeat here.
	if injectionType == "File" && repeat != "none" {
		fm.Log().Errorf("InjectNode %s: a File injection is sent from the button, 'repeat' must be 'none'", node.NodeUid)
		return nil, fmt.Errorf("a File injection is sent from the node's button: repeat must be 'none'")
	}

	jsonMessage := map[string]any{}
	if injectionType == "JSON" {
		if err := json.Unmarshal([]byte(node.Settings["json"].(string)), &jsonMessage); err != nil {
			fm.Log().Errorf("InjectNode %s: failed to unmarshal json: %v", node.NodeUid, err)
			return nil, fmt.Errorf("failed to unmarshal jsonSchema: %w", err)
		}
	}

	logTopic := fm.GetTopicByTopicRef(p.GetAssetId(), p.GetDigitalTwinId(), "dtmlog")
	logSubject := utils.TopicToNatsSubject(logTopic.TopicType, logTopic.GroupUid, logTopic.TopicUid)

	msgChan := make(chan common.Message, 100)

	return &InjectNode{
		BaseNode: BaseNode{
			NodeUid:    node.NodeUid,
			Name:       node.Name,
			Xpos:       node.Xpos,
			Ypos:       node.Ypos,
			NumOutputs: node.NumOutputs,
			Settings:   node.Settings,
			Debug:      node.Debug,
			Type:       "Inject",
			LogSubject: logSubject,
			Fm:         fm,
			Pipeline:   p,
			Cancel:     nil,
			Ctx:        nil,
			status:     common.NodeStatusCreated,
		},
		TopicIn:           topicIn,
		Repeat:            repeat,
		Every:             every,
		StartTime:         startTime,
		EndTime:           endTime,
		SpecificTime:      specificTime,
		DaysOfWeek:        daysOfWeek,
		Timezone:          timezone,
		InjectionType:     injectionType,
		Json:              jsonMessage,
		MsgChan:           msgChan,
		isCurrentlyLeader: false,
	}, nil
}

func (n *InjectNode) Start(ctx context.Context, log *logger.Logger, needReinitialization bool) {
	if n.GetStatus() == common.NodeStatusRunning {
		log.Infof("InjectNode %s is already running", n.NodeUid)
		return
	}

	nodectx, nodeCancel := context.WithCancel(ctx)
	n.Ctx = nodectx
	n.Cancel = nodeCancel

	n.SetStatus(common.NodeStatusRunning)
	log.Infof("Starting InjectNode with UID: %s", n.NodeUid)

	// Initialize leadership status based on the current replica index and number of replicas
	n.leadershipMutex.Lock()
	n.isCurrentlyLeader = n.IsLeader()
	n.leadershipMutex.Unlock()

	n.wg.Add(1)
	go n.handleNatsSubscription(log, n.TopicIn, n.processNatsMessage)

	if n.Repeat != "none" {
		n.wg.Add(1)
		go n.monitorLeadershipChanges(log)
	}

	// Initialize periodic tasks if this node is the leader
	if n.isCurrentlyLeader && n.Repeat != "none" {
		n.startPeriodicTasks(log)
	}
}

// forThisNode says whether a message on the shared inject topic is addressed
// to this node through the Inject-Node header.
func (n *InjectNode) forThisNode(msg *nats.Msg) bool {
	return msg.Header != nil && msg.Header.Get(injectNodeHeader) == n.NodeUid
}

func (n *InjectNode) processNatsMessage(msg *nats.Msg, log *logger.Logger) error {
	if !n.forThisNode(msg) {
		return nil
	}
	message, err := injectedMessage(msg)
	if err != nil {
		return fmt.Errorf("message for node %s: %w", n.NodeUid, err)
	}

	topic := message.GetTopic()
	if topic != "" && topic != n.TopicIn {
		return n.Fm.NatsPublish(topic, msg.Data)
	}

	n.sendToOutputs(message, log)
	return nil
}

func (n *InjectNode) processMessage(msg common.Message, log *logger.Logger) error {
	message := message.NewMessage(msg.GetTopic(), msg.GetPayload(), nil, "", nil)
	n.sendToOutputs(message, log)
	return nil
}

func (n *InjectNode) runPeriodicTask(periodicCtx context.Context, interval time.Duration) {
	defer common.Survive(n.Fm.Log(), "node "+n.Type+" "+n.NodeUid)
	defer n.wg.Done()

	switch n.Repeat {
	case "interval":
		n.runSimpleInterval(periodicCtx, interval)
	case "interval_between_times":
		n.runIntervalBetweenTimes(periodicCtx, interval)
	case "interval_at_specific_time":
		n.runAtSpecificTime(periodicCtx)
	}
}

func (n *InjectNode) runSimpleInterval(periodicCtx context.Context, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-ticker.C:
			n.sendMessage()
		case <-periodicCtx.Done():
			n.Fm.Log().Infof("InjectNode %s context cancelled, stopping simple interval", n.NodeUid)
			return
		}
	}
}

func (n *InjectNode) Stop(log *logger.Logger) {
	if n.GetStatus() == common.NodeStatusStopped {
		log.Infof("Node %s is already stopped", n.NodeUid)
		return
	}

	n.SetStatus(common.NodeStatusStopped)

	if n.Cancel != nil {
		n.Cancel()
	}

	n.stopPeriodicTasks()

	n.wg.Wait()
	n.SetStatus(common.NodeStatusStopped)
	log.Infof("Node %s stopped successfully", n.NodeUid)
}

func (n *InjectNode) isValidDay(now time.Time) bool {
	if len(n.DaysOfWeek) == 0 {
		return true // Si no se especifican días, todos son válidos
	}

	currentWeekday := int(now.Weekday()) // 0=Sunday, 1=Monday, ..., 6=Saturday
	return slices.Contains(n.DaysOfWeek, currentWeekday)
}

func (n *InjectNode) runIntervalBetweenTimes(periodicCtx context.Context, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	loc, err := time.LoadLocation(n.Timezone)
	if err != nil {
		n.Fm.Log().Errorf("InjectNode %s: invalid timezone %s, using UTC", n.NodeUid, n.Timezone)
		loc = time.UTC
	}

	for {
		select {
		case <-ticker.C:
			now := time.Now().In(loc)
			if n.isWithinTimeRange(now) && n.isValidDay(now) {
				n.sendMessage()
			}
		case <-periodicCtx.Done():
			n.Fm.Log().Infof("InjectNode %s context cancelled, stopping interval between times", n.NodeUid)
			return
		}
	}
}

// Función mejorada para interval_at_specific_time con soporte para DaysOfWeek
func (n *InjectNode) runAtSpecificTime(periodicCtx context.Context) {
	loc, err := time.LoadLocation(n.Timezone)
	if err != nil {
		n.Fm.Log().Errorf("InjectNode %s: invalid timezone %s, using UTC", n.NodeUid, n.Timezone)
		loc = time.UTC
	}

	for {
		nextTime := n.getNextSpecificTime(loc)
		if nextTime.IsZero() {
			n.Fm.Log().Errorf("InjectNode %s: no valid next time found", n.NodeUid)
			return
		}

		duration := time.Until(nextTime)
		timer := time.NewTimer(duration)

		select {
		case <-timer.C:
			now := time.Now().In(loc)
			if n.isValidDay(now) {
				n.sendMessage()
			}
		case <-periodicCtx.Done():
			timer.Stop()
			n.Fm.Log().Infof("InjectNode %s context cancelled, stopping specific times", n.NodeUid)
			return
		}

		timer.Stop()
	}
}

func (n *InjectNode) getNextSpecificTime(loc *time.Location) time.Time {
	now := time.Now().In(loc)
	today := now.Truncate(24 * time.Hour)

	// Función para verificar tiempos en una fecha específica
	getNextTimeForDate := func(date time.Time, startFromTime time.Time) (time.Time, bool) {
		if !n.isValidDay(date) {
			return time.Time{}, false
		}

		targetTime := n.parseTimeForDate(date, n.SpecificTime, loc)
		if targetTime.After(startFromTime) {
			return targetTime, true
		}

		return time.Time{}, false
	}

	// Primero, buscar en el día actual
	if nextTime, found := getNextTimeForDate(today, now); found {
		return nextTime
	}

	// Buscar en los próximos días
	for dayOffset := 1; dayOffset < 8; dayOffset++ {
		checkDate := today.AddDate(0, 0, dayOffset)
		if nextTime, found := getNextTimeForDate(checkDate, checkDate.Add(-1*time.Second)); found {
			return nextTime
		}
	}

	return time.Time{}
}

func (n *InjectNode) sendMessage() {
	var payload map[string]any
	if len(n.Json) > 0 {
		payload = n.Json
	} else {
		payload = map[string]any{
			"timestamp": time.Now().UnixMilli(),
		}
	}

	message := message.NewMessage("interval/"+n.NodeUid, payload, nil, "", nil)

	n.MsgChan <- message
}

func (n *InjectNode) isWithinTimeRange(now time.Time) bool {
	currentTime := now.Format("15:04")
	return isTimeAfterOrEqual(currentTime, n.StartTime) && isTimeAfterOrEqual(n.EndTime, currentTime)
}

func (n *InjectNode) parseTimeForDate(date time.Time, timeStr string, loc *time.Location) time.Time {
	parts := strings.Split(timeStr, ":")
	if len(parts) != 2 {
		return time.Time{}
	}

	hour, err := strconv.Atoi(parts[0])
	if err != nil {
		return time.Time{}
	}

	minute, err := strconv.Atoi(parts[1])
	if err != nil {
		return time.Time{}
	}

	return time.Date(date.Year(), date.Month(), date.Day(), hour, minute, 0, 0, loc)
}

func (n *InjectNode) listenToPeriodicMessages(listenCtx context.Context, log *logger.Logger, processor func(common.Message, *logger.Logger) error) {
	defer n.wg.Done()

	for {
		select {
		case msg := <-n.MsgChan:
			if n.GetStatus() != common.NodeStatusRunning {
				log.Infof("InjectNode %s not running, discarding message", n.NodeUid)
				continue
			}
			if err := func() (err error) {
				defer common.Recovered(&err, log, "node "+n.Type+" "+n.NodeUid)
				return processor(msg, log)
			}(); err != nil {
				n.HandleError(err)
			}
		case <-listenCtx.Done():
			log.Infof("InjectNode %s message listening stopped", n.NodeUid)
			return
		}
	}
}

func (n *InjectNode) monitorLeadershipChanges(log *logger.Logger) {
	defer common.Survive(log, "node "+n.Type+" "+n.NodeUid)
	defer n.wg.Done()
	ticker := time.NewTicker(1 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ticker.C:
			currentLeaderStatus := n.IsLeader()

			n.leadershipMutex.Lock()
			wasLeader := n.isCurrentlyLeader
			n.isCurrentlyLeader = currentLeaderStatus
			n.leadershipMutex.Unlock()

			if wasLeader != currentLeaderStatus {
				if currentLeaderStatus {
					log.Infof("InjectNode %s: Replica became leader, starting periodic tasks", n.NodeUid)
					if n.Repeat != "none" {
						n.startPeriodicTasks(log)
					}
				} else {
					log.Infof("InjectNode %s: Replica lost leadership, stopping periodic tasks", n.NodeUid)
					n.stopPeriodicTasks()
				}
			}
		case <-n.Ctx.Done():
			log.Infof("InjectNode %s: Leadership monitoring stopped", n.NodeUid)
			return
		}
	}
}

func (n *InjectNode) startPeriodicTasks(log *logger.Logger) {
	n.leadershipMutex.Lock()
	defer n.leadershipMutex.Unlock()

	// If periodic tasks are already running, do nothing
	if n.periodicTaskCancel != nil {
		return
	}

	periodicCtx, periodicCancel := context.WithCancel(n.Ctx)
	n.periodicTaskCancel = periodicCancel

	listenCtx, listenCancel := context.WithCancel(n.Ctx)
	n.periodicListenCancel = listenCancel

	n.wg.Add(2)
	interval := time.Duration(n.Every * float64(time.Second))
	go n.runPeriodicTask(periodicCtx, interval)
	go n.listenToPeriodicMessages(listenCtx, log, n.processMessage)
}

func (n *InjectNode) stopPeriodicTasks() {
	n.leadershipMutex.Lock()
	defer n.leadershipMutex.Unlock()

	if n.periodicTaskCancel != nil {
		n.periodicTaskCancel()
		n.periodicTaskCancel = nil
	}

Drain:
	for {
		select {
		case msg := <-n.MsgChan:
			n.Fm.Log().Warnf("Discarding pending message during stop: %+v", msg)
		default:
			break Drain
		}
	}

	if n.periodicListenCancel != nil {
		n.periodicListenCancel()
		n.periodicListenCancel = nil
	}
}

func validateTimeFormat(timeStr string) error {
	parts := strings.Split(timeStr, ":")
	if len(parts) != 2 {
		return fmt.Errorf("time must be in HH:MM format")
	}

	hour, err := strconv.Atoi(parts[0])
	if err != nil || hour < 0 || hour > 23 {
		return fmt.Errorf("invalid hour: must be between 00-23")
	}

	minute, err := strconv.Atoi(parts[1])
	if err != nil || minute < 0 || minute > 59 {
		return fmt.Errorf("invalid minute: must be between 00-59")
	}

	return nil
}

func isTimeAfter(timeA, timeB string) bool {
	partsA := strings.Split(timeA, ":")
	partsB := strings.Split(timeB, ":")

	hourA, _ := strconv.Atoi(partsA[0])
	minuteA, _ := strconv.Atoi(partsA[1])
	hourB, _ := strconv.Atoi(partsB[0])
	minuteB, _ := strconv.Atoi(partsB[1])

	if hourA > hourB {
		return true
	}
	if hourA == hourB && minuteA > minuteB {
		return true
	}
	return false
}

func isTimeAfterOrEqual(timeA, timeB string) bool {
	return timeA == timeB || isTimeAfter(timeA, timeB)
}

var dayNames = []string{"Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"}

func readDaysOfWeek(node common.NodeData) ([]int, error) {
	daysOfWeek := []int{}
	daysOfWeekArray, ok := node.Settings["daysOfWeek"].([]string)
	if !ok {
		return []int{0, 1, 2, 3, 4, 5, 6}, nil // default to all days if not specified
	}

	for _, day := range daysOfWeekArray {
		weekday := -1
		for i, name := range dayNames {
			if day == name {
				weekday = i
				break
			}
		}
		if weekday == -1 {
			return nil, fmt.Errorf("invalid day of week: %s", day)
		}
		daysOfWeek = append(daysOfWeek, weekday)
	}

	return daysOfWeek, nil
}

// injectedMessage builds the message of a press of the node's button. JSON
// (Timestamp and JSON injections) gives a payload; any other Content-Type is
// a file the browser sends as the mobile sensors do (an image, each frame of
// a video as image/jpeg, an audio clip): a file message like those of a
// Listen node, with the Payload-* headers as payload fields and the time of
// X-Capture-Ts as its timestamp.
func injectedMessage(msg *nats.Msg) (*message.Message, error) {
	contentType := "application/json"
	if msg.Header != nil {
		if ct := msg.Header.Get("Content-Type"); ct != "" {
			contentType = ct
		}
	}
	if contentType == "application/json" {
		var rawMessage map[string]any
		if err := json.Unmarshal(msg.Data, &rawMessage); err != nil {
			return nil, fmt.Errorf("failed to unmarshal message: %w", err)
		}
		return message.NewMessage(msg.Subject, rawMessage, nil, "", nil), nil
	}
	if len(msg.Data) == 0 {
		return nil, fmt.Errorf("empty %s file", contentType)
	}
	name := msg.Subject
	if msg.Header != nil && msg.Header.Get("Payload-FileName") != "" {
		name = msg.Header.Get("Payload-FileName")
	}
	out := message.NewMessage(msg.Subject, payloadFromHeaders(msg.Header), nil, contentType, &common.File{
		Name:        name,
		ContentType: contentType,
		Data:        msg.Data,
	})
	addMissingTimestamp(out, messageTimestamp(msg.Header, time.Now()))
	return out, nil
}
