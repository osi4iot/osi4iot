package certrenewer

import (
	"fmt"
	"os"
	"strings"

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/aws/credentials"
	"github.com/aws/aws-sdk-go/aws/session"
	"github.com/aws/aws-sdk-go/service/route53"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

// The hosted zone where the TXT records of the DNS-01 challenge go. lego's Route53 provider writes them in the zone
// of AWS_HOSTED_ZONE_ID without checking that it is the domain's: with the zone of another domain (the state of
// another platform reused) Route 53 refuses them ("RRSet with DNS name _acme-challenge.a.com. is not permitted in
// zone b.com."), and Let's Encrypt is asked for nothing. It is checked here first, and the zone of the domain, if the
// account has it, taken instead.

// route53Zones is the part of the Route 53 API used here.
type route53Zones interface {
	GetHostedZone(*route53.GetHostedZoneInput) (*route53.GetHostedZoneOutput, error)
	ListHostedZonesByName(*route53.ListHostedZonesByNameInput) (*route53.ListHostedZonesByNameOutput, error)
}

var newRoute53Zones = func(pd *types.PlatformData) (route53Zones, error) {
	pi := pd.PlatformInfo
	sess, err := session.NewSession(&aws.Config{
		Region:      aws.String(utils.AwsRegionCode(pi.AWSRegionRoute53)),
		Credentials: credentials.NewStaticCredentials(pi.AWSAccessKeyIDRoute53, pi.AWSSecretAccessKeyRoute53, ""),
	})
	if err != nil {
		return nil, err
	}
	return route53.New(sess), nil
}

func zoneName(name string) string { return strings.ToLower(strings.TrimSuffix(name, ".")) }

// zoneCovers: the zone holds the names of the domain (the domain itself or one of its parents)
func zoneCovers(zone, domain string) bool {
	return domain == zone || strings.HasSuffix(domain, "."+zone)
}

func bareZoneID(id string) string { return strings.TrimPrefix(strings.TrimSpace(id), "/hostedzone/") }

// domainZone finds the public hosted zone of the domain in the account: that of the domain, else that of the closest
// of its parents ("iot.example.com" in the zone "example.com")
func domainZone(api route53Zones, domain string) (id, name string, err error) {
	labels := strings.Split(domain, ".")
	for i := 0; i+1 < len(labels); i++ {
		candidate := strings.Join(labels[i:], ".")
		out, err := api.ListHostedZonesByName(&route53.ListHostedZonesByNameInput{
			DNSName:  aws.String(candidate),
			MaxItems: aws.String("10"),
		})
		if err != nil {
			return "", "", err
		}
		for _, z := range out.HostedZones {
			if z == nil || zoneName(aws.StringValue(z.Name)) != candidate {
				continue
			}
			if z.Config != nil && aws.BoolValue(z.Config.PrivateZone) {
				continue // Let's Encrypt does not see a private zone
			}
			return bareZoneID(aws.StringValue(z.Id)), candidate, nil
		}
	}
	return "", "", nil
}

// hostedZoneFor gives the hosted zone of the domain: the one configured when it is the domain's (or it cannot be
// checked: the keys may only be allowed to change records), else the domain's zone in the account, with a note that
// says so. An error when the configured zone is another domain's and the account has none for this one.
func hostedZoneFor(api route53Zones, domain, configured string) (id, note string, err error) {
	domain = zoneName(domain)
	configured = bareZoneID(configured)
	wrong := ""
	if configured != "" {
		out, err := api.GetHostedZone(&route53.GetHostedZoneInput{Id: aws.String(configured)})
		if err != nil || out.HostedZone == nil {
			return configured, "", nil
		}
		name := zoneName(aws.StringValue(out.HostedZone.Name))
		if zoneCovers(name, domain) {
			return configured, "", nil
		}
		wrong = name
	}
	found, name, err := domainZone(api, domain)
	if err != nil {
		if configured == "" {
			return "", "", fmt.Errorf("could not look for the Route 53 hosted zone of %s: %w", domain, err)
		}
		return "", "", fmt.Errorf("the Route 53 hosted zone %s is that of %s, not of %s, and the zone of %s could not be "+
			"looked for (%v): the Route 53 keys need route53:ListHostedZonesByName", configured, wrong, domain, domain, err)
	}
	if found == "" {
		if configured == "" {
			return "", "", fmt.Errorf("the AWS account of the Route 53 keys has no public hosted zone for %s", domain)
		}
		return "", "", fmt.Errorf("the Route 53 hosted zone %s is that of %s, not of %s, and the AWS account of the Route 53 "+
			"keys has no public hosted zone for %s", configured, wrong, domain, domain)
	}
	if configured == "" {
		return found, fmt.Sprintf("Route 53 hosted zone of %s: %s", name, found), nil
	}
	return found, fmt.Sprintf("The Route 53 hosted zone %s is that of %s, not of %s: using %s (%s), and keeping it in the "+
		"state file", configured, wrong, domain, found, name), nil
}

// checkHostedZone puts the domain's hosted zone in the platform data and in AWS_HOSTED_ZONE_ID (for lego), and saves
// the state file when it changed.
func checkHostedZone(pd *types.PlatformData) error {
	api, err := newRoute53Zones(pd)
	if err != nil {
		return nil // lego says it, with its own error
	}
	id, note, err := hostedZoneFor(api, pd.PlatformInfo.DomainName, pd.PlatformInfo.AWSHostedZoneIdRoute53)
	if err != nil {
		return err
	}
	if note != "" {
		fmt.Println(note)
	}
	if id == bareZoneID(pd.PlatformInfo.AWSHostedZoneIdRoute53) {
		return nil
	}
	pd.PlatformInfo.AWSHostedZoneIdRoute53 = id
	if err := os.Setenv("AWS_HOSTED_ZONE_ID", id); err != nil {
		return fmt.Errorf("error setting AWS_HOSTED_ZONE_ID: %w", err)
	}
	if err := utils.WritePlatformDataToFile(pd); err != nil {
		return fmt.Errorf("error saving the hosted zone in the state file: %w", err)
	}
	return nil
}
