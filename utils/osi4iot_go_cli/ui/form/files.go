package form

import (
	"crypto/x509"
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strings"
	"time"

	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/certrenewer"
	"golang.org/x/crypto/ssh"
)

const maxFileSize = 1 << 20

// userHome is the home of who runs the command: under sudo, not root's.
func userHome() string {
	if name := os.Getenv("SUDO_USER"); name != "" && name != "root" {
		if u, err := user.Lookup(name); err == nil && u.HomeDir != "" {
			return u.HomeDir
		}
	}
	if home, err := os.UserHomeDir(); err == nil {
		return home
	}
	return "."
}

func expandPath(path string) string {
	if path == "~" || strings.HasPrefix(path, "~/") || strings.HasPrefix(path, `~\`) {
		return filepath.Join(userHome(), path[1:])
	}
	return path
}

func shortPath(path string) string {
	home := userHome()
	if rest, ok := strings.CutPrefix(path, home+string(filepath.Separator)); ok {
		return "~" + string(filepath.Separator) + rest
	}
	return path
}

// fileContent reads the file of an answer. The platform keeps the content:
// one defined before may no longer have the file where it was.
func (w *wizard) fileContent(key string) ([]byte, error) {
	path := w.get(key)
	pi, certs := &w.pd.PlatformInfo, &w.pd.Certs.DomainCerts
	storedPath, stored := "", ""
	switch key {
	case "AWS_SSH_KEY_PATH":
		storedPath, stored = pi.AwsSshKeyPath, pi.AwsSshKey
	case "DOMAIN_SSL_CERT_CRT_PATH":
		storedPath, stored = pi.DOMAIN_SSL_CERT_CRT_PATH, certs.SslCertCrt
	case "DOMAIN_SSL_PRIVATE_KEY_PATH":
		storedPath, stored = pi.DOMAIN_SSL_PRIVATE_KEY_PATH, certs.PrivateKey
	case "DOMAIN_SSL_CA_PEM_PATH":
		storedPath, stored = pi.DOMAIN_SSL_CA_PEM_PATH, certs.SslCaPem
	}
	if path == "" {
		return nil, nil
	}
	if isPasted(path) {
		content := pastedPEM(path)
		if len(content) == 0 {
			return nil, errors.New("the text is not complete: paste it from its BEGIN line to its END line")
		}
		return content, nil
	}
	info, err := os.Stat(expandPath(path))
	switch {
	case err != nil && path == storedPath && stored != "":
		return []byte(stored), nil
	case errors.Is(err, os.ErrNotExist):
		return nil, errors.New("the file does not exist")
	case err != nil:
		return nil, err
	case !info.Mode().IsRegular():
		return nil, errors.New("it is not a file")
	case info.Size() > maxFileSize:
		return nil, errors.New("the file is too large to be a key or a certificate")
	}
	return os.ReadFile(expandPath(path))
}

func checkSSHKey(w *wizard, _ string) (string, error) {
	content, err := w.fileContent("AWS_SSH_KEY_PATH")
	if err != nil {
		return "", err
	}
	key, err := ssh.ParsePrivateKey(content)
	var encrypted *ssh.PassphraseMissingError
	if errors.As(err, &encrypted) {
		return "", errors.New("the key has a passphrase: use one without it")
	}
	if err != nil {
		return "", errors.New("it is not an SSH private key")
	}
	return "Valid key (" + key.PublicKey().Type() + ")", nil
}

func (w *wizard) inspectCert() (*x509.Certificate, int, error) {
	content, err := w.fileContent("DOMAIN_SSL_CERT_CRT_PATH")
	if err != nil {
		return nil, 0, err
	}
	if _, err := x509.ParseCertificate(content); err == nil {
		return nil, 0, errors.New("it is in DER format. To PEM: openssl x509 -inform DER -in FILE -out FILE.pem")
	}
	return certrenewer.InspectCert(w.get("DOMAIN_NAME"), content, time.Now())
}

func checkCert(w *wizard, _ string) (string, error) {
	leaf, chain, err := w.inspectCert()
	if err != nil {
		return "", err
	}
	note := fmt.Sprintf("Covers %s, valid until %s", w.get("DOMAIN_NAME"), leaf.NotAfter.Format("2006-01-02"))
	if chain > 0 {
		note += ", with the CA's"
	}
	return note, nil
}

func checkCertKey(w *wizard, _ string) (string, error) {
	key, err := w.fileContent("DOMAIN_SSL_PRIVATE_KEY_PATH")
	if err != nil {
		return "", err
	}
	cert, err := w.fileContent("DOMAIN_SSL_CERT_CRT_PATH")
	if err != nil {
		return "", nil // said in its own field
	}
	matched, err := certrenewer.CheckKey(key, cert)
	if err != nil {
		return "", err
	}
	if !matched {
		return "Valid key", nil
	}
	return "It is the key of the certificate", nil
}

// caMaterial checks the three files together, as `osi4iot certs import` does.
func (w *wizard) caMaterial() (certrenewer.CaCertsMaterial, error) {
	var files [3][]byte
	for i, key := range []string{"DOMAIN_SSL_PRIVATE_KEY_PATH", "DOMAIN_SSL_CERT_CRT_PATH", "DOMAIN_SSL_CA_PEM_PATH"} {
		content, err := w.fileContent(key)
		if err != nil {
			return certrenewer.CaCertsMaterial{}, err
		}
		files[i] = content
	}
	return certrenewer.PrepareCaCerts(w.get("DOMAIN_NAME"), files[0], files[1], files[2], time.Now())
}

func checkCA(w *wizard, value string) (string, error) {
	if _, err := w.fileContent("DOMAIN_SSL_CA_PEM_PATH"); err != nil {
		return "", err
	}
	if _, _, err := w.inspectCert(); err != nil {
		return "", nil // said in the certificate's field, as those of the key
	}
	if _, err := checkCertKey(w, ""); err != nil || w.get("DOMAIN_SSL_PRIVATE_KEY_PATH") == "" {
		return "", nil
	}
	_, err := w.caMaterial()
	if errors.Is(err, certrenewer.ErrNoChain) {
		return "", errors.New("the certificate file has only the domain's certificate: choose that of the CA that issued it")
	}
	if err != nil {
		return "", err
	}
	if value == "" {
		return "Not needed: the certificate file carries them", nil
	}
	return "They issued the certificate", nil
}
