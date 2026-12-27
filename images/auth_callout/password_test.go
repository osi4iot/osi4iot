package main

import "testing"

// a hash made by admin_api (utils/helpers/password.ts)
const testHash = "$argon2id$v=19$m=19456,t=2,p=1$fRclrb6OAmN+xYjZ3mTI1g$N3iyr+fkh1yv1fwNPOGkzDFURC3Di3KYVOMKuUENTy4"
const testPassword = "Correct horse 1"

func TestVerifyPassword(t *testing.T) {
	if !VerifyPassword(testPassword, testHash) {
		t.Fatal("a right password was refused")
	}
	for name, c := range map[string][2]string{
		"another password": {"correct horse 1", testHash},
		"empty password":   {"", testHash},
		"no hash":          {testPassword, ""},
		"not argon2id":     {testPassword, "0a1b2c"},
		"too much memory":  {testPassword, "$argon2id$v=19$m=4194304,t=2,p=1$c2FsdHNhbHQ$AAAAAAAAAAAAAAAAAAAAAAAAAAA"},
		"empty key":        {testPassword, "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$"},
	} {
		if VerifyPassword(c[0], c[1]) {
			t.Errorf("%s: accepted", name)
		}
	}
}
