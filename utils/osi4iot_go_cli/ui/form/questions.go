package form

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/resources"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

const (
	localDeployment = "Local deployment"
	onPremise       = "On-premise cluster deployment"
	awsCluster      = "AWS cluster deployment"

	noCerts      = "No certs"
	caCerts      = "Certs provided by an CA"
	route53Certs = "Let's encrypt certs with DNS-01 challenge and AWS Route 53 provider"
)

// choiceNames are how the answers whose text is stored are read.
var choiceNames = map[string]string{
	localDeployment: "This computer",
	onPremise:       "On-premise cluster",
	awsCluster:      "AWS cluster",
	noCerts:         "None (http)",
	caCerts:         "Issued by a CA (files)",
	route53Certs:    "Let's Encrypt with AWS Route 53",
}

func choiceName(choice string) string {
	if name := choiceNames[choice]; name != "" {
		return name
	}
	return choice
}

type kind int

const (
	textKind kind = iota
	passwordKind
	choiceKind
	fileKind
)

// field is one question. What depends on other answers (whether it is
// asked, its choices) is decided when the steps are built, so nothing has
// to be added or removed when an answer changes.
type field struct {
	key     string
	label   string
	help    string
	group   string // heading before the field, when it starts a group
	kind    kind
	choices []string
	rules   []string // see ui/validation
	exts    []string // of a file; "" is a file without extension
	// check runs after the rules; its note says what is right about the answer
	check func(w *wizard, value string) (note string, err error)
}

type step struct {
	id     string
	title  string
	intro  string
	fields []field
}

const (
	stepPlatform      = "platform"
	stepAdmin         = "admin"
	stepDeployment    = "deployment"
	stepNodes         = "nodes"
	stepStorage       = "storage"
	stepDomain        = "domain"
	stepNotifications = "notifications"
	stepAdvanced      = "advanced"
	stepReview        = "review"
)

// fixedAnswers is what the form does not ask: the same in every new
// platform. The map starts with the whole world (its inhabited lands:
// with the poles it would open one zoom level further away) until there
// are sites.
var fixedAnswers = map[string]string{
	"MIN_LONGITUDE":             "-180",
	"MAX_LONGITUDE":             "180",
	"MIN_LATITUDE":              "-60",
	"MAX_LATITUDE":              "80",
	"MAIN_ORGANIZATION_NAME":    "Main Org",
	"MAIN_ORGANIZATION_ACRONYM": "MAIN_ORG",

	// changed afterwards with `osi4iot service resources` and `service scale`
	"MESSAGING_SVC_RESOURCES":               "0.25CPU-500Mb",
	"IOT_DATA_STORAGE_SVC_RESOURCES":        "0.25CPU-500Mb",
	"ADMIN_DATA_STORAGE_SVC_RESOURCES":      "0.25CPU-500Mb",
	"UI_SVC_RESOURCES":                      "0.25CPU-500Mb",
	"PIPELINES_SVC_RESOURCES":               resources.PipelinesDefaultSize,
	"DEFAULT_NUMBER_OF_PIPELINES_INSTANCES": "1",
	"LOCAL_RESOURCE_UTILIZATION_PERCENTAGE": "100",
}

func nodeKey(n int, name string) string { return fmt.Sprintf("Node_%d_%s", n, name) }

// defaultAnswer is the answer of a question that has not been touched.
func (w *wizard) defaultAnswer(key string) string {
	switch key {
	case "PLATFORM_NAME":
		return "OSI-DEMO"
	case "PLATFORM_PHRASE":
		return "Open source integration for internet of things"
	case "DEFAULT_TIME_ZONE":
		return "Europe/Madrid"
	case "DEPLOYMENT_MODE":
		return "development"
	case "DEPLOYMENT_LOCATION":
		return localDeployment
	case "DEFAULT_NUMBER_OF_NATS_REPLICAS":
		return "1"
	case "NUMBER_OF_SWARM_NODES":
		return "1"
	case "USE_AWS_EBS_VOLUMES":
		return "no"
	case "NETWORK_INTERFACE":
		return "eth0"
	case "USE_PATRONI_TOOL":
		return "yes"
	case "NUM_PATRONI_ADMIN_NODES", "NUM_PATRONI_METRICS_NODES":
		if w.numNodes() >= 3 {
			return "3"
		}
		return "1"
	case "S3_BUCKET_TYPE":
		return utils.S3BucketTypeGarage
	case "S3_BUCKET_NAME":
		return strings.ReplaceAll(strings.ToLower(w.get("PLATFORM_NAME")), ".", "-")
	case "AWS_REGION_S3_BUCKET", "AWS_REGION_ROUTE_53":
		return "Europe (Ireland)"
	case "DOMAIN_CERTS_TYPE":
		if w.get("DEPLOYMENT_LOCATION") == localDeployment {
			return noCerts
		}
		return route53Certs
	case "TIMESCALE_DATA_RET_INT_DAYS":
		return "7"
	case "REGISTRATION_TOKEN_LIFETIME":
		return "86400"
	case "ACCESS_TOKEN_LIFETIME":
		return "604800"
	case "REFRESH_TOKEN_LIFETIME":
		return "31536000"
	}
	if strings.HasPrefix(key, "Node_") && strings.HasSuffix(key, "_Role") {
		if key == nodeKey(1, "Role") {
			return "Manager"
		}
		return "Platform worker"
	}
	return ""
}

func (w *wizard) numNodes() int {
	if w.get("DEPLOYMENT_LOCATION") == localDeployment {
		return 1
	}
	n, err := strconv.Atoi(w.get("NUMBER_OF_SWARM_NODES"))
	if err != nil || n < 1 {
		return 1
	}
	return min(n, 100)
}

// steps builds the steps with the questions that the answers so far call for.
func (w *wizard) steps() []step {
	location := w.get("DEPLOYMENT_LOCATION")
	cluster := location != localDeployment

	steps := []step{
		{id: stepPlatform, title: "Platform", fields: []field{
			{key: "PLATFORM_NAME", label: "Platform name", rules: []string{"required", "platformName"},
				help: "4 to 15 letters, numbers, dots or hyphens."},
			{key: "DEFAULT_TIME_ZONE", label: "Time zone", rules: []string{"required", "timeZone"},
				help: "Name of the zone, such as Europe/Madrid or America/Bogota."},
			{key: "DEPLOYMENT_MODE", label: "Deployment mode", kind: choiceKind, choices: []string{"development", "production"}},
		}},
		{id: stepAdmin, title: "Administrator", intro: "The first user, who administers the whole platform.", fields: []field{
			{key: "PLATFORM_ADMIN_FIRST_NAME", label: "First name", rules: []string{"required", "minlen:2", "maxlen:20"}},
			{key: "PLATFORM_ADMIN_SURNAME", label: "Last name", rules: []string{"required", "minlen:2", "maxlen:20"}},
			{key: "PLATFORM_ADMIN_USER_NAME", label: "User name", rules: []string{"required", "minlen:6", "maxlen:20"}, check: checkUserName,
				help: "6 to 20 letters, numbers, dots, hyphens or underscores."},
			{key: "PLATFORM_ADMIN_EMAIL", label: "Email", rules: []string{"required", "email"}},
			{key: "PLATFORM_ADMIN_PASSWORD", label: "Password", kind: passwordKind, rules: []string{"required"}, check: checkAdminPassword,
				help: "8 to 20 letters, numbers, dots, hyphens or underscores."},
			{key: retypedPassword, label: "Retype the password", kind: passwordKind, rules: []string{"required"}, check: checkRetyped},
		}},
	}

	deployment := step{id: stepDeployment, title: "Deployment", fields: []field{
		{key: "DEPLOYMENT_LOCATION", label: "Where it is deployed", kind: choiceKind, choices: []string{localDeployment, onPremise, awsCluster}},
	}}
	if location == awsCluster {
		deployment.fields = append(deployment.fields,
			field{key: "AWS_SSH_KEY_PATH", label: "SSH key of the instances", kind: fileKind, rules: []string{"required"}, exts: []string{".pem", ".key", ""}, check: checkSSHKey,
				help: "Private key of the key pair the EC2 instances were launched with."},
			field{key: "USE_AWS_EBS_VOLUMES", label: "Use EBS volumes", kind: choiceKind, choices: []string{"yes", "no"},
				help: "No: the local disks, better for the services that replicate their own data."})
	}
	if cluster {
		deployment.fields = append(deployment.fields, field{key: "NUMBER_OF_SWARM_NODES", label: "Number of nodes",
			rules: []string{"required", "int", "minval:1", "maxval:100"}, help: "Machines of the cluster. Their data are asked in the next step."})
	}
	deployment.fields = append(deployment.fields, field{key: "DEFAULT_NUMBER_OF_NATS_REPLICAS", label: "NATS servers", kind: choiceKind,
		choices: []string{"1", "3", "5"}, check: checkNatsServers, help: "Messaging. With 3 or 5 it keeps working when one fails."})
	steps = append(steps, deployment)

	if cluster {
		nodes := step{id: stepNodes, title: "Nodes"}
		if location == onPremise {
			nodes.intro = "Continue installs the platform's SSH key on each node, with its password."
		}
		for n := 1; n <= w.numNodes(); n++ {
			nodes.fields = append(nodes.fields,
				field{key: nodeKey(n, "Label"), group: fmt.Sprintf("Node %d", n), label: "Label", rules: []string{"required", "minlen:3", "maxlen:20"}, check: checkNodeLabel},
				field{key: nodeKey(n, "IP"), label: "IP", rules: []string{"required", "ip"}, check: checkNodeIP},
				field{key: nodeKey(n, "UserName"), label: "User name", rules: []string{"required"}, help: "User of the node, with sudo."},
				field{key: nodeKey(n, "Role"), label: "Role", kind: choiceKind, choices: []string{"Manager", "Platform worker", "Pipelines worker", "FEM worker"}, check: checkNodeRole})
			if location == onPremise {
				nodes.fields = append(nodes.fields, field{key: nodeKey(n, "Password"), label: "Password", kind: passwordKind, rules: []string{"required"}})
			}
		}
		if location == onPremise && w.numNodes() > 1 {
			nodes.fields = append(nodes.fields,
				field{key: "FLOATING_IP_ADDRESS", group: "Managers", label: "Floating IP", rules: []string{"required", "ip"},
					help: "Free address of the network that moves to a manager that is up."},
				field{key: "NETWORK_INTERFACE", label: "Network interface", rules: []string{"required", "minlen:3"}, help: "That of the managers, such as eth0 or eno1."})
		}
		steps = append(steps, nodes)
	}

	storage := step{id: stepStorage, title: "Storage", fields: []field{
		{key: "USE_PATRONI_TOOL", label: "Databases with Patroni", kind: choiceKind, choices: []string{"yes", "no"},
			help: "High availability and continuous backups to the bucket."},
	}}
	// a local platform has one node of each, whatever is answered
	if cluster && w.get("USE_PATRONI_TOOL") == "yes" {
		storage.fields = append(storage.fields,
			field{key: "NUM_PATRONI_ADMIN_NODES", label: "Nodes of the admin database", kind: choiceKind, choices: []string{"1", "3", "5"}},
			field{key: "NUM_PATRONI_METRICS_NODES", label: "Nodes of the metrics database", kind: choiceKind, choices: []string{"1", "3", "5"}})
	}
	storage.fields = append(storage.fields, field{key: "S3_BUCKET_TYPE", label: "S3 storage", kind: choiceKind, choices: utils.S3BucketTypes,
		help: "Local Garage keeps the files in the platform itself."})
	if w.get("S3_BUCKET_TYPE") == utils.S3BucketTypeAWS {
		storage.fields = append(storage.fields,
			field{key: "AWS_ACCESS_KEY_ID_S3_BUCKET", label: "AWS access key id", kind: passwordKind, rules: []string{"required"}},
			field{key: "AWS_SECRET_ACCESS_KEY_S3_BUCKET", label: "AWS secret access key", kind: passwordKind, rules: []string{"required"}},
			field{key: "AWS_REGION_S3_BUCKET", label: "AWS region", kind: choiceKind, choices: utils.AwsRegions})
	}
	storage.fields = append(storage.fields, field{key: "S3_BUCKET_NAME", label: "Bucket name", rules: []string{"required"}, check: checkBucketName,
		help: "3 to 63 lowercase letters, numbers or hyphens."})
	steps = append(steps, storage)

	certTypes := []string{noCerts, caCerts, route53Certs}
	if cluster {
		certTypes = certTypes[1:]
	}
	domain := step{id: stepDomain, title: "Domain & SSL", fields: []field{
		{key: "DOMAIN_NAME", label: "Domain name", rules: []string{"required"}, check: checkDomain, help: "Without https://, such as iot.example.org."},
		{key: "DOMAIN_CERTS_TYPE", label: "Certificates", kind: choiceKind, choices: certTypes},
	}}
	switch w.get("DOMAIN_CERTS_TYPE") {
	case caCerts:
		certExts := []string{".crt", ".cer", ".pem", ".ca-bundle"}
		domain.fields = append(domain.fields,
			field{key: "DOMAIN_SSL_CERT_CRT_PATH", label: "Certificate", kind: fileKind, rules: []string{"required"}, exts: certExts, check: checkCert,
				help: "That of the domain (PEM). It may carry the CA's after it (fullchain)."},
			field{key: "DOMAIN_SSL_PRIVATE_KEY_PATH", label: "Private key", kind: fileKind, rules: []string{"required"}, exts: []string{".key", ".pem"}, check: checkCertKey},
			field{key: "DOMAIN_SSL_CA_PEM_PATH", label: "CA certificates", kind: fileKind, exts: certExts, check: checkCA,
				help: "Empty when the certificate file already carries them."})
	case route53Certs:
		domain.fields = append(domain.fields,
			field{key: "AWS_ACCESS_KEY_ID_ROUTE_53", label: "AWS access key id", kind: passwordKind, rules: []string{"required"}},
			field{key: "AWS_SECRET_ACCESS_KEY_ROUTE_53", label: "AWS secret access key", kind: passwordKind, rules: []string{"required"}},
			field{key: "AWS_REGION_ROUTE_53", label: "AWS region", kind: choiceKind, choices: utils.AwsRegions},
			field{key: "AWS_HOSTED_ZONE_ID_ROUTE_53", label: "Hosted zone id", kind: passwordKind, rules: []string{"required"}})
	}

	return append(steps, domain,
		step{id: stepNotifications, title: "Notifications", fields: []field{
			{key: "NOTIFICATIONS_EMAIL_ADDRESS", group: "Email", label: "Email account", rules: []string{"required", "email"}, help: "The platform sends its emails from it."},
			{key: "NOTIFICATIONS_EMAIL_PASSWORD", label: "Password", kind: passwordKind, rules: []string{"required"}},
			{key: "TELEGRAM_BOTTOKEN", group: "Telegram", label: "Bot token", kind: passwordKind, rules: []string{"required", "minlen:20"}, help: "Given by @BotFather. See docs/telegram.md."},
			{key: "MAIN_ORGANIZATION_TELEGRAM_CHAT_ID", label: "Chat id", rules: []string{"required", "int", "maxlen:15"}, help: "Of the Telegram group of the platform's main group."},
			{key: "MAIN_ORGANIZATION_TELEGRAM_INVITATION_LINK", label: "Invitation link", rules: []string{"required", "url", "maxlen:60"}, help: "Of that Telegram group."},
		}},
		step{id: stepAdvanced, title: "Advanced", intro: "These values suit most platforms: you can go on without changing them.", fields: []field{
			{key: "PLATFORM_PHRASE", label: "Phrase of the home page", rules: []string{"required"}},
			{key: "TIMESCALE_DATA_RET_INT_DAYS", label: "Days of data in the database", rules: []string{"required", "int", "minval:1"}, help: "Older measurements stay in the bucket."},
			{key: "REGISTRATION_TOKEN_LIFETIME", label: "Registration token (seconds)", rules: []string{"required", "int", "minval:3600"}},
			{key: "ACCESS_TOKEN_LIFETIME", label: "Access token (seconds)", rules: []string{"required", "int", "minval:3600"}},
			{key: "REFRESH_TOKEN_LIFETIME", label: "Refresh token (seconds)", rules: []string{"required", "int", "minval:86400"}},
		}},
		step{id: stepReview, title: "Review"})
}

// storedAnswers are those of a platform defined before (one that was
// deleted): the form opens with them.
func storedAnswers(pd *types.PlatformData) map[string]string {
	pi := pd.PlatformInfo
	answers := map[string]string{}
	if pi.PlatformName == "" {
		return answers
	}
	for key, value := range map[string]string{
		"PLATFORM_NAME": pi.PlatformName, "DOMAIN_NAME": pi.DomainName, "PLATFORM_PHRASE": pi.PlatformPhrase,
		"DEFAULT_TIME_ZONE": pi.DefaultTimeZone, "DEPLOYMENT_MODE": pi.DeploymentMode, "DEPLOYMENT_LOCATION": pi.DeploymentLocation,
		"PLATFORM_ADMIN_FIRST_NAME": pi.PlatformAdminFirstName, "PLATFORM_ADMIN_SURNAME": pi.PlatformAdminSurname,
		"PLATFORM_ADMIN_USER_NAME": pi.PlatformAdminUserName, "PLATFORM_ADMIN_EMAIL": pi.PlatformAdminEmail,
		"PLATFORM_ADMIN_PASSWORD": pi.PlatformAdminPassword, retypedPassword: pi.PlatformAdminPassword,
		"AWS_SSH_KEY_PATH": pi.AwsSshKeyPath, "USE_AWS_EBS_VOLUMES": utils.BoolValueToStr(pi.UseAwsEbsVolumes),
		"NUMBER_OF_SWARM_NODES":           utils.IntValueToStr(len(pi.NodesData)),
		"DEFAULT_NUMBER_OF_NATS_REPLICAS": utils.IntValueToStr(pi.DefaultNumOfNatsReplicas),
		"FLOATING_IP_ADDRESS":             pi.FloatingIPAddress, "NETWORK_INTERFACE": pi.NetworkInterface,
		"USE_PATRONI_TOOL":          utils.BoolValueToStr(pi.UsePatroniTool),
		"NUM_PATRONI_ADMIN_NODES":   utils.IntValueToStr(pi.NumPatroniAdminNodes),
		"NUM_PATRONI_METRICS_NODES": utils.IntValueToStr(pi.NumPatroniMetricsNodes),
		"S3_BUCKET_TYPE":            pi.S3BucketType, "S3_BUCKET_NAME": pi.S3BucketName,
		"AWS_ACCESS_KEY_ID_S3_BUCKET": pi.AWSAccessKeyIDS3Bucket, "AWS_SECRET_ACCESS_KEY_S3_BUCKET": pi.AWSSecretAccessKeyS3Bucket,
		"AWS_REGION_S3_BUCKET": pi.AWSRegionS3Bucket, "DOMAIN_CERTS_TYPE": pi.DomainCertsType,
		"DOMAIN_SSL_CERT_CRT_PATH": pi.DOMAIN_SSL_CERT_CRT_PATH, "DOMAIN_SSL_PRIVATE_KEY_PATH": pi.DOMAIN_SSL_PRIVATE_KEY_PATH,
		"DOMAIN_SSL_CA_PEM_PATH":     pi.DOMAIN_SSL_CA_PEM_PATH,
		"AWS_ACCESS_KEY_ID_ROUTE_53": pi.AWSAccessKeyIDRoute53, "AWS_SECRET_ACCESS_KEY_ROUTE_53": pi.AWSSecretAccessKeyRoute53,
		"AWS_REGION_ROUTE_53": pi.AWSRegionRoute53, "AWS_HOSTED_ZONE_ID_ROUTE_53": pi.AWSHostedZoneIdRoute53,
		"NOTIFICATIONS_EMAIL_ADDRESS": pi.NotificationsEmailAddress, "NOTIFICATIONS_EMAIL_PASSWORD": pi.NotificationsEmailPassword,
		"TELEGRAM_BOTTOKEN": pi.TelegramBotToken, "MAIN_ORGANIZATION_TELEGRAM_CHAT_ID": pi.MainOrganizationTelegramChatID,
		"MAIN_ORGANIZATION_TELEGRAM_INVITATION_LINK": pi.MainOrganizationTelegramInviteLink,
		"TIMESCALE_DATA_RET_INT_DAYS":                strings.Split(pi.TimescaleDataRetentionInterval, " ")[0],
		"REGISTRATION_TOKEN_LIFETIME":                utils.IntValueToStr(pi.RegistrationTokenLifetime),
		"ACCESS_TOKEN_LIFETIME":                      utils.IntValueToStr(pi.AccessTokenLifetime),
		"REFRESH_TOKEN_LIFETIME":                     utils.IntValueToStr(pi.RefreshTokenLifetime),
	} {
		if value != "" {
			answers[key] = value
		}
	}
	// those that were pasted have no path
	certs := pd.Certs.DomainCerts
	for key, content := range map[string]string{
		"AWS_SSH_KEY_PATH": pi.AwsSshKey, "DOMAIN_SSL_CERT_CRT_PATH": certs.SslCertCrt,
		"DOMAIN_SSL_PRIVATE_KEY_PATH": certs.PrivateKey, "DOMAIN_SSL_CA_PEM_PATH": certs.SslCaPem,
	} {
		if answers[key] == "" && isPasted(content) {
			answers[key] = content
		}
	}
	for i, node := range pi.NodesData {
		for name, value := range map[string]string{
			"Label": node.NodeLabel, "IP": node.NodeIP, "UserName": node.NodeUserName, "Role": node.NodeRole, "Password": node.NodePassword,
		} {
			if value != "" {
				answers[nodeKey(i+1, name)] = value
			}
		}
	}
	return answers
}

// ── checks of single answers ──

const retypedPassword = "PLATFORM_ADMIN_PASSWORD_RETYPED"

var (
	// those admin_api asks for at the login: others could never enter
	userNamePattern = regexp.MustCompile(`^[a-zA-Z0-9._-]+$`)
	passwordPattern = regexp.MustCompile(`^[a-zA-Z0-9._-]{8,20}$`)
	domainPattern   = regexp.MustCompile(`^[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?$`)
	bucketPattern   = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$`)
)

func checkUserName(_ *wizard, value string) (string, error) {
	if !userNamePattern.MatchString(value) {
		return "", errors.New("only letters, numbers, dots, hyphens and underscores")
	}
	return "", nil
}

func checkAdminPassword(_ *wizard, value string) (string, error) {
	if !passwordPattern.MatchString(value) {
		return "", errors.New("it must have 8 to 20 letters, numbers, dots, hyphens or underscores")
	}
	return "", nil
}

func checkRetyped(w *wizard, value string) (string, error) {
	if value != w.get("PLATFORM_ADMIN_PASSWORD") {
		return "", errors.New("the passwords are not the same")
	}
	return "", nil
}

func checkDomain(_ *wizard, value string) (string, error) {
	if !domainPattern.MatchString(value) {
		return "", errors.New("only the name, without https:// nor paths")
	}
	return "", nil
}

func checkBucketName(_ *wizard, value string) (string, error) {
	if !bucketPattern.MatchString(value) || strings.HasPrefix(value, "xn--") || strings.HasSuffix(value, "-s3alias") {
		return "", errors.New("it must have 3 to 63 lowercase letters, numbers or hyphens, and start and end with a letter or a number")
	}
	return "", nil
}

func checkNatsServers(w *wizard, value string) (string, error) {
	if servers, _ := strconv.Atoi(value); w.get("DEPLOYMENT_LOCATION") != localDeployment && servers > w.numNodes() {
		return "", fmt.Errorf("the cluster needs at least %d nodes for %d servers", servers, servers)
	}
	return "", nil
}

// repeatedInNode says which earlier node has this value too, or 0.
func (w *wizard) repeatedInNode(name, value string) int {
	seen := 0
	for n := 1; n <= w.numNodes(); n++ {
		if w.get(nodeKey(n, name)) == value {
			if seen != 0 {
				return seen
			}
			seen = n
		}
	}
	return 0
}

func checkNodeLabel(w *wizard, value string) (string, error) {
	if n := w.repeatedInNode("Label", value); n != 0 {
		return "", fmt.Errorf("it is also the label of another node (%d)", n)
	}
	return "", nil
}

func checkNodeIP(w *wizard, value string) (string, error) {
	if n := w.repeatedInNode("IP", value); n != 0 {
		return "", fmt.Errorf("it is also the IP of another node (%d)", n)
	}
	return "", nil
}

func checkNodeRole(w *wizard, _ string) (string, error) {
	for n := 1; n <= w.numNodes(); n++ {
		if w.get(nodeKey(n, "Role")) == "Manager" {
			return "", nil
		}
	}
	return "", errors.New("one of the nodes must be a Manager")
}
