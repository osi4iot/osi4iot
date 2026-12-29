package form

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/crypto"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/data"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

func newTest(t *testing.T, pi types.PlatformInfo) *wizard {
	t.Helper()
	before := data.Data
	t.Cleanup(func() { data.Data = before })
	data.Data = &types.PlatformData{PlatformInfo: pi}
	return newWizard(data.Data)
}

func press(w *wizard, keys ...tea.KeyType) {
	for _, k := range keys {
		w.Update(tea.KeyMsg{Type: k})
	}
}

func write(w *wizard, text string) {
	w.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(text)})
}

func fill(w *wizard, answers ...string) {
	for _, a := range answers {
		write(w, a)
		press(w, tea.KeyEnter)
	}
}

func asked(w *wizard) []string {
	var keys []string
	for _, s := range w.steps() {
		for _, f := range s.fields {
			keys = append(keys, f.key)
		}
	}
	return keys
}

// A local platform, typed from the first question to the last, and its state file.
func TestLocalPlatform(t *testing.T) {
	t.Chdir(t.TempDir())
	crypto.SetNoEncrypt(true)
	defer crypto.SetNoEncrypt(false)

	w := newTest(t, types.PlatformInfo{})
	press(w, tea.KeyPgDown)
	fill(w, "Ana", "López", "analopez", "ana@example.org", "Test-pass-1", "Test-pass-1")
	press(w, tea.KeyEnter, tea.KeyPgDown, tea.KeyPgDown)
	if w.stepID != stepDomain {
		t.Fatalf("at %s", w.stepID)
	}
	fill(w, "iot.example.org")
	press(w, tea.KeyPgDown)
	fill(w, "n@example.org", "abcd efgh", "123456:ABCDEFGHIJKLMNOPQRST", "-5104410051", "https://t.me/+abc")
	press(w, tea.KeyEnter, tea.KeyEnter)
	if w.stepID != stepReview || w.focus != focusCreate {
		t.Fatalf("at %s, %s", w.stepID, w.focus)
	}
	press(w, tea.KeyEnter)
	if !w.confirmed {
		t.Fatalf("not confirmed: %s", w.notice)
	}
	if err := createPlatform(w); err != nil {
		t.Fatal(err)
	}

	raw, err := os.ReadFile("osi4iot_state.json")
	if err != nil {
		t.Fatal(err)
	}
	var pd types.PlatformData
	if err := json.Unmarshal(raw, &pd); err != nil {
		t.Fatal(err)
	}
	pi := pd.PlatformInfo
	for name, ok := range map[string]bool{
		"user":              pi.PlatformAdminSurname == "López" && pi.PlatformAdminPassword == "Test-pass-1",
		"main organization": pi.MainOrganizationName == "Main Org" && pi.MainOrganizationAcronym == "MAIN_ORG",
		"map":               pi.MinLongitude == -180 && pi.MaxLatitude == 80,
		"resources":         pi.PipelinesSvcResources == "0.25CPU-1500Mb" && pi.DefaultNumPipelinesInstances == 1,
		"patroni":           pi.UsePatroniTool && pi.NumPatroniAdminNodes == 1 && pi.PostgresUser == "patroni_admin",
		"defaults":          pi.TimescaleDataRetentionInterval == "7 days" && pi.AccessTokenLifetime == 604800 && pi.DomainCertsType == noCerts,
		"bucket":            pi.S3BucketName == "osi-demo" && pi.NATSBackupS3Prefix == "s3://osi-demo/backups/nats_streams",
		"notifications":     pi.NotificationsEmailUser == "n@example.org" && pi.NotificationsEmailPassword == "abcd efgh" && pi.TelegramBotToken != "",
		"node":              len(pi.NodesData) == 1 && pi.NumberOfSwarmNodes == 1,
	} {
		if !ok {
			t.Errorf("%s is not what was answered", name)
		}
	}
}

func TestWhatIsAsked(t *testing.T) {
	w := newTest(t, types.PlatformInfo{})
	has := func(key string) bool { return slices.Contains(asked(w), key) }
	for key := range fixedAnswers {
		if has(key) {
			t.Errorf("%s is asked", key)
		}
	}
	if has("NUM_PATRONI_ADMIN_NODES") || has(nodeKey(1, "IP")) {
		t.Error("a local platform is asked about nodes")
	}

	w.answer("DEPLOYMENT_LOCATION", onPremise)
	w.answer("NUMBER_OF_SWARM_NODES", "3")
	if !has("FLOATING_IP_ADDRESS") || !has(nodeKey(3, "Password")) || has(nodeKey(4, "IP")) || !has("NUM_PATRONI_ADMIN_NODES") {
		t.Errorf("on premise: %v", asked(w))
	}
	if w.get("DOMAIN_CERTS_TYPE") == noCerts {
		t.Error("a cluster without certificates")
	}
	w.answer("DEPLOYMENT_LOCATION", awsCluster)
	if !has("USE_AWS_EBS_VOLUMES") || !has("AWS_SSH_KEY_PATH") || has(nodeKey(1, "Password")) || has("FLOATING_IP_ADDRESS") {
		t.Errorf("AWS: %v", asked(w))
	}
	seen := map[string]bool{}
	for _, key := range asked(w) {
		if seen[key] {
			t.Errorf("%s is twice", key)
		}
		seen[key] = true
	}
}

func TestClusterNodesStored(t *testing.T) {
	w := newTest(t, types.PlatformInfo{})
	for key, value := range map[string]string{
		"DEPLOYMENT_LOCATION": onPremise, "NUMBER_OF_SWARM_NODES": "2", "FLOATING_IP_ADDRESS": "10.0.0.9", "NETWORK_INTERFACE": "eno1",
		nodeKey(1, "Label"): "one", nodeKey(1, "IP"): "10.0.0.1", nodeKey(1, "UserName"): "ana", nodeKey(1, "Password"): "pw",
		nodeKey(2, "Label"): "two", nodeKey(2, "IP"): "10.0.0.1", nodeKey(2, "UserName"): "ana", nodeKey(2, "Password"): "pw",
	} {
		w.answer(key, value)
	}
	if w.errs[nodeKey(2, "IP")] == "" {
		t.Error("two nodes with the same IP")
	}
	w.answer(nodeKey(2, "IP"), "10.0.0.2")
	if err := w.saveAnswers(); err != nil {
		t.Fatal(err)
	}
	pi := w.pd.PlatformInfo
	if len(pi.NodesData) != 2 || pi.NodesData[0].NodeRole != "Manager" || pi.NodesData[1].NodeIP != "10.0.0.2" ||
		pi.FloatingIPAddress != "10.0.0.9" || pi.NetworkInterface != "eno1" || pi.NumberOfSwarmNodes != 2 {
		t.Errorf("%+v", pi)
	}

	// it is not created before its nodes have the platform's key
	i := stepIndex(w.steps(), stepNodes)
	if key, _ := w.problem(w.steps()[i]); key != focusNext {
		t.Errorf("the nodes are taken as checked (%q)", key)
	}
	w.verified[stepNodes] = w.fingerprint(w.steps()[i])
	if key, text := w.problem(w.steps()[i]); key != "" {
		t.Error(text)
	}
	w.answer(nodeKey(2, "Password"), "other")
	if key, _ := w.problem(w.steps()[i]); key == "" {
		t.Error("a password changed afterwards is not checked again")
	}
}

func TestAnswersOfADeletedPlatform(t *testing.T) {
	w := newTest(t, types.PlatformInfo{PlatformName: "DEMO", DomainName: "iot.example.org", TimescaleDataRetentionInterval: "30 days"})
	if w.get("USE_PATRONI_TOOL") != "no" || w.get("DOMAIN_NAME") != "iot.example.org" || w.get("TIMESCALE_DATA_RET_INT_DAYS") != "30" {
		t.Errorf("%v", w.answers)
	}
	if fresh := newTest(t, types.PlatformInfo{}); fresh.get("USE_PATRONI_TOOL") != "yes" {
		t.Error("Patroni is not the default of a new platform")
	}
}

func TestAdministratorCanLogIn(t *testing.T) {
	for password, ok := range map[string]bool{"Test-pass_1.": true, "short": false, "with spaces 1": false, "contraseña1": false, strings.Repeat("a", 21): false} {
		if _, err := checkAdminPassword(nil, password); (err == nil) != ok {
			t.Errorf("%q: %v", password, err)
		}
	}
}

// Passing over a choice with the arrows does not change it, and leaving asks.
func TestKeys(t *testing.T) {
	w := newTest(t, types.PlatformInfo{})
	press(w, tea.KeyDown, tea.KeyDown, tea.KeyDown, tea.KeyDown)
	if w.focus != focusNext || w.get("DEPLOYMENT_MODE") != "development" {
		t.Errorf("focus %s, mode %s", w.focus, w.get("DEPLOYMENT_MODE"))
	}
	press(w, tea.KeyUp, tea.KeyDown, tea.KeyEnter)
	if w.get("DEPLOYMENT_MODE") != "production" {
		t.Error("Enter does not choose")
	}
	press(w, tea.KeyCtrlC)
	if !w.quitting {
		t.Error("Ctrl+C does not ask")
	}
	write(w, "n")
	if w.quitting {
		t.Error("n leaves")
	}

	at := tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{'#'}, Alt: true}
	if got := fixKey(at, "windows"); got.Alt || string(got.Runes) != "#" {
		t.Errorf("AltGr on Windows: %+v", got)
	}
	if got := fixKey(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("abc\n"), Paste: true}, "linux"); string(got.Runes) != "abc" {
		t.Errorf("pasted: %q", got.Runes)
	}
}

func TestFileFinder(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("SUDO_USER", "")
	if err := os.MkdirAll(filepath.Join(home, "certs", "old"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"b.CRT", "a.key", "notes.txt", ".hidden.crt"} {
		if err := os.WriteFile(filepath.Join(home, "certs", name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	names := func(p *picker) string {
		var n []string
		for _, item := range p.shown() {
			n = append(n, item.name)
		}
		return strings.Join(n, " ")
	}
	key := func(p *picker, k tea.KeyType, text string) (string, bool) {
		return p.update(tea.KeyMsg{Type: k, Runes: []rune(text)}, 10)
	}

	p := newFilePicker(field{exts: []string{".crt"}}, "", "")
	if p.dir != home {
		t.Fatalf("opens at %s", p.dir)
	}
	key(p, tea.KeyEnter, "") // certs
	if got := names(p); got != "old b.CRT" {
		t.Errorf("shown: %s", got)
	}
	key(p, tea.KeyCtrlA, "")
	if got := names(p); got != "old a.key b.CRT notes.txt" {
		t.Errorf("all: %s", got)
	}
	key(p, tea.KeyCtrlA, "")
	key(p, tea.KeyRunes, ".h")
	if got := names(p); got != ".hidden.crt" {
		t.Errorf("hidden: %s", got)
	}
	key(p, tea.KeyBackspace, "")
	key(p, tea.KeyBackspace, "")
	key(p, tea.KeyBackspace, "") // up
	if p.dir != home || p.shown()[p.cursor].name != "certs" {
		t.Errorf("up: %s, %d", p.dir, p.cursor)
	}
	key(p, tea.KeyEnter, "")
	key(p, tea.KeyDown, "")
	if value, done := key(p, tea.KeyEnter, ""); !done || value != filepath.Join(home, "certs", "b.CRT") {
		t.Errorf("chosen: %q", value)
	}
	if got := expandPath(shortPath(filepath.Join(home, "certs"))); got != filepath.Join(home, "certs") {
		t.Errorf("~: %s", got)
	}
}

func TestConsoles(t *testing.T) {
	for _, c := range []struct {
		goos string
		env  map[string]string
		want bool
	}{
		{"linux", map[string]string{"TERM": "xterm-256color", "LANG": "es_ES.UTF-8"}, true},
		{"linux", map[string]string{"TERM": "linux", "LANG": "es_ES.UTF-8"}, false},
		{"linux", map[string]string{"TERM": "xterm", "LANG": "C"}, false},
		{"darwin", map[string]string{"TERM": "xterm-256color"}, true},
		{"windows", nil, false},
		{"windows", map[string]string{"WT_SESSION": "x"}, true},
		{"darwin", map[string]string{"OSI4IOT_ASCII": "1"}, false},
	} {
		if got := hasUnicode(c.goos, func(k string) string { return c.env[k] }); got != c.want {
			t.Errorf("%s %v: %v", c.goos, c.env, got)
		}
	}
}

// Every step fits in its window, whatever its size, and in ASCII it is only that.
func TestViewFits(t *testing.T) {
	w := newTest(t, types.PlatformInfo{})
	w.answer("DEPLOYMENT_LOCATION", onPremise)
	w.answer("NUMBER_OF_SWARM_NODES", "4")
	w.answer("DOMAIN_CERTS_TYPE", caCerts)
	w.answer("S3_BUCKET_TYPE", "Cloud AWS S3")
	for _, unicode := range []bool{true, false} {
		w.theme = newTheme(unicode, false)
		for _, size := range [][2]int{{40, 12}, {60, 20}, {80, 24}, {200, 50}, {20, 5}} {
			w.Update(tea.WindowSizeMsg{Width: size[0], Height: size[1]})
			for _, s := range w.steps() {
				w.goTo(s.id)
				for _, f := range s.fields {
					w.shownErr[f.key] = true
				}
				for _, focus := range w.focusOrder(s) {
					w.setFocus(focus)
					view := w.View()
					lines := strings.Split(view, "\n")
					if len(lines) > size[1] {
						t.Fatalf("%v %s: %d lines", size, focus, len(lines))
					}
					for _, l := range lines {
						if lipgloss.Width(l) > size[0] {
							t.Fatalf("%v %s: %q", size, focus, l)
						}
						if !unicode && strings.ContainsFunc(l, func(r rune) bool { return r > 126 }) {
							t.Fatalf("not ASCII: %q", l)
						}
					}
					pointer := w.theme.pointer
					if size[0] >= minWidth && strings.Count(view, pointer) < 1 {
						t.Fatalf("%v %s: the focus is not seen\n%s", size, focus, view)
					}
				}
			}
		}
	}
}

func TestPastedCertificates(t *testing.T) {
	files := testCerts(t, "iot.example.org")
	atCerts := func() *wizard {
		w := newTest(t, types.PlatformInfo{})
		w.answer("DOMAIN_NAME", "iot.example.org")
		w.answer("DOMAIN_CERTS_TYPE", caCerts)
		w.goTo(stepDomain)
		w.setFocus("DOMAIN_SSL_CERT_CRT_PATH")
		return w
	}
	paste := func(w *wizard, text string) {
		w.lastKey = w.lastKey.Add(-pasteGap * 100)
		w.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(text), Paste: true})
	}
	slow := func(w *wizard, k tea.KeyType) {
		w.lastKey = w.lastKey.Add(-pasteGap * 100)
		press(w, k)
	}
	check := func(name string, w *wizard) {
		t.Helper()
		for _, key := range []string{"DOMAIN_SSL_CERT_CRT_PATH", "DOMAIN_SSL_PRIVATE_KEY_PATH", "DOMAIN_SSL_CA_PEM_PATH"} {
			if w.errs[key] != "" || w.notes[key] == "" {
				t.Errorf("%s: %s: %q", name, key, w.errs[key])
			}
		}
	}

	// the three, one in each question
	w := atCerts()
	for _, text := range []string{files.cert, files.key, files.ca} {
		paste(w, strings.ReplaceAll(text, "\n", "\r"))
		slow(w, tea.KeyEnter)
	}
	check("pasted", w)
	if w.focus != focusNext {
		t.Errorf("focus: %s", w.focus)
	}
	secret := strings.Split(files.key, "\n")[2]
	for _, focus := range w.focusOrder(w.step()) {
		w.setFocus(focus)
		if view := w.View(); strings.Contains(view, secret[:10]) || !strings.Contains(view, "Pasted text") {
			t.Fatalf("what is pasted is drawn:\n%s", view)
		}
	}
	if err := w.saveAnswers(); err != nil {
		t.Fatal(err)
	}
	if pi := w.pd.PlatformInfo; pi.DOMAIN_SSL_PRIVATE_KEY_PATH != "" || w.pd.Certs.DomainCerts.PrivateKey != files.key {
		t.Errorf("stored: path %q", pi.DOMAIN_SSL_PRIVATE_KEY_PATH)
	}
	// a platform deleted and created again has them
	w.pd.PlatformInfo.PlatformName = "DEMO"
	check("stored", newWizard(w.pd))

	// the certificate with that of the CA after it, by a console that types what is pasted
	w = atCerts()
	for _, c := range files.cert + files.ca {
		w.lastKey = time.Now()
		if c == '\n' {
			press(w, tea.KeyEnter)
		} else {
			write(w, string(c))
		}
	}
	if w.focus != "DOMAIN_SSL_CERT_CRT_PATH" {
		t.Fatalf("the paste moved to %s", w.focus)
	}
	slow(w, tea.KeyEnter)
	paste(w, files.key)
	check("typed", w)

	// Ctrl+V: the line breaks arrive as spaces
	w = atCerts()
	w.input.SetValue("")
	before := w.input.Value()
	w.input.SetValue(files.cert)
	f, _ := w.focusedField()
	w.inputChanged(f, before)
	if w.errs[f.key] != "" {
		t.Error(w.errs[f.key])
	}

	paste(w, files.cert[:200])
	if !strings.Contains(w.errs[f.key], "not complete") {
		t.Errorf("incomplete: %q", w.errs[f.key])
	}
	slow(w, tea.KeyBackspace)
	if w.get(f.key) != "" {
		t.Error("Backspace does not remove it")
	}
	paste(w, "/etc/ssl/a.pem\n")
	if w.get(f.key) != "/etc/ssl/a.pem" {
		t.Errorf("a path: %q", w.get(f.key))
	}
}

type certFiles struct{ cert, key, ca string }

func testCerts(t *testing.T, domain string) certFiles {
	t.Helper()
	fail := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	encode := func(kind string, der []byte) string {
		return string(pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: der}))
	}
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	fail(err)
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	fail(err)
	ca := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "CA"}, NotBefore: time.Now().Add(-time.Hour),
		NotAfter: time.Now().Add(time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	leaf := &x509.Certificate{SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: domain}, NotBefore: ca.NotBefore, NotAfter: ca.NotAfter, DNSNames: []string{domain}}
	caDER, err := x509.CreateCertificate(rand.Reader, ca, ca, &caKey.PublicKey, caKey)
	fail(err)
	leafDER, err := x509.CreateCertificate(rand.Reader, leaf, ca, &key.PublicKey, caKey)
	fail(err)
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	fail(err)
	return certFiles{encode("CERTIFICATE", leafDER), encode("PRIVATE KEY", keyDER), encode("CERTIFICATE", caDER)}
}
