package certrenewer

import (
	"errors"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/service/route53"
)

// fakeZones: the hosted zones of an account, by id
type fakeZones struct {
	zones   map[string]string // id -> name
	private map[string]bool
	getErr  error
	listErr error
	lists   int
}

func (f *fakeZones) GetHostedZone(in *route53.GetHostedZoneInput) (*route53.GetHostedZoneOutput, error) {
	if f.getErr != nil {
		return nil, f.getErr
	}
	name, ok := f.zones[aws.StringValue(in.Id)]
	if !ok {
		return nil, errors.New("NoSuchHostedZone")
	}
	return &route53.GetHostedZoneOutput{HostedZone: &route53.HostedZone{Id: in.Id, Name: aws.String(name + ".")}}, nil
}

func (f *fakeZones) ListHostedZonesByName(in *route53.ListHostedZonesByNameInput) (*route53.ListHostedZonesByNameOutput, error) {
	f.lists++
	if f.listErr != nil {
		return nil, f.listErr
	}
	out := &route53.ListHostedZonesByNameOutput{}
	for id, name := range f.zones {
		if name == aws.StringValue(in.DNSName) {
			out.HostedZones = append(out.HostedZones, &route53.HostedZone{
				Id: aws.String("/hostedzone/" + id), Name: aws.String(name + "."),
				Config: &route53.HostedZoneConfig{PrivateZone: aws.Bool(f.private[id])},
			})
		}
	}
	return out, nil
}

func TestHostedZoneFor(t *testing.T) {
	account := &fakeZones{zones: map[string]string{"ZDICAPUA": "dicapuaiot.com", "ZOSI": "osi4iot.com"}}

	// the zone of another domain (the case of the error): the domain's, with a note
	id, note, err := hostedZoneFor(account, "osi4iot.com", "ZDICAPUA")
	if err != nil || id != "ZOSI" || !strings.Contains(note, "dicapuaiot.com") {
		t.Errorf("another domain's zone: %q %q %v", id, note, err)
	}
	// the right one, also written as /hostedzone/…: kept, without asking for the list
	account.lists = 0
	if id, note, err := hostedZoneFor(account, "osi4iot.com", "/hostedzone/ZOSI"); err != nil || id != "ZOSI" || note != "" || account.lists != 0 {
		t.Errorf("the domain's zone: %q %q %v", id, note, err)
	}
	// a subdomain in its parent's zone
	if id, _, err := hostedZoneFor(account, "iot.osi4iot.com", "ZOSI"); err != nil || id != "ZOSI" {
		t.Errorf("a subdomain: %q %v", id, err)
	}
	if id, _, err := hostedZoneFor(account, "iot.osi4iot.com", "ZDICAPUA"); err != nil || id != "ZOSI" {
		t.Errorf("a subdomain with another domain's zone: %q %v", id, err)
	}
	// none configured: looked for
	if id, _, err := hostedZoneFor(account, "osi4iot.com", ""); err != nil || id != "ZOSI" {
		t.Errorf("none configured: %q %v", id, err)
	}
	// another domain's zone and none for this one: a clear error, before Let's Encrypt
	_, _, err = hostedZoneFor(account, "other.org", "ZDICAPUA")
	if err == nil || !strings.Contains(err.Error(), "dicapuaiot.com") || !strings.Contains(err.Error(), "no public hosted zone for other.org") {
		t.Errorf("no zone: %v", err)
	}
	// a private zone does not count
	private := &fakeZones{zones: map[string]string{"ZDICAPUA": "dicapuaiot.com", "ZP": "osi4iot.com"}, private: map[string]bool{"ZP": true}}
	if _, _, err := hostedZoneFor(private, "osi4iot.com", "ZDICAPUA"); err == nil {
		t.Error("a private zone was taken")
	}
	// keys that may not read the zone: the configured one, as before
	denied := &fakeZones{zones: account.zones, getErr: errors.New("AccessDenied")}
	if id, _, err := hostedZoneFor(denied, "osi4iot.com", "ZDICAPUA"); err != nil || id != "ZDICAPUA" {
		t.Errorf("not readable: %q %v", id, err)
	}
}
