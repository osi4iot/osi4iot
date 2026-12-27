//go:build ignore

// The keys of a platform to spend: NATS (NKeys) and the identity of its Garage node, written in the file of the argument.
// run.sh runs it inside images/auth_callout, which has the library.
package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"github.com/nats-io/nkeys"
	"os"
)

func main() {
	p := func(n string, k nkeys.KeyPair) {
		s, _ := k.Seed()
		u, _ := k.PublicKey()
		fmt.Printf("%s_SEED=%s\n%s_PUB=%s\n", n, s, n, u)
	}
	for _, n := range []string{"ADMINAPI", "PIPE", "VECTOR", "CLI", "SYSMAN", "FEM", "PADMIN", "NADMIN"} {
		k, _ := nkeys.CreateUser()
		p(n, k)
	}
	a, _ := nkeys.CreateAccount()
	p("ISSUER", a)
	x, _ := nkeys.CreateCurveKeys()
	p("XKEY", x)
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	os.WriteFile(os.Args[1], priv, 0644)
	fmt.Printf("GNODE=%s\n", hex.EncodeToString(pub))
}
