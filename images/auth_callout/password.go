package main

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"

	"fmt"
	jwt_rc "github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/argon2"
	"golang.org/x/crypto/pbkdf2"
	"strings"
)

type IJwtPayload struct {
	ID     string `json:"id"`
	Email  string `json:"email"`
	Action string `json:"action"`
	jwt_rc.RegisteredClaims
}

// The largest costs accepted in a stored hash: a damaged one must not take the memory of the service
const (
	maxArgonMemory = 256 * 1024 // KiB
	maxArgonTime   = 16
)

// VerifyPassword checks a password against its argon2id hash in PHC format, as admin_api stores it
// ($argon2id$v=19$m=19456,t=2,p=1$salt$hash): its utils/helpers/password.ts
func VerifyPassword(password, encoded string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false
	}
	var version int
	if _, err := fmt.Sscanf(parts[2], "v=%d", &version); err != nil || version != argon2.Version {
		return false
	}
	var memory, time uint32
	var threads uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &memory, &time, &threads); err != nil {
		return false
	}
	if memory == 0 || memory > maxArgonMemory || time == 0 || time > maxArgonTime || threads == 0 {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil {
		return false
	}
	hash, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(hash) < 16 {
		return false
	}
	own := argon2.IDKey([]byte(password), salt, time, memory, threads, uint32(len(hash)))
	return subtle.ConstantTimeCompare(own, hash) == 1
}

// VerifyDeviceSecret checks the password of a device, which admin_api makes at random (assetGraph): it needs no costly
// hash, and many devices may connect at once
func VerifyDeviceSecret(password, matchHash, salt string) bool {
	own := hex.EncodeToString(pbkdf2.Key([]byte(password), []byte(salt), 10000, 50, sha256.New))
	return subtle.ConstantTimeCompare([]byte(own), []byte(matchHash)) == 1
}

func VerifyJWT(tokenString, jwtSecret string) (*IJwtPayload, error) {
	token, err := jwt_rc.ParseWithClaims(tokenString, &IJwtPayload{}, func(token *jwt_rc.Token) (interface{}, error) {
		if token.Method.Alg() != "HS256" {
			return nil, fmt.Errorf("unexpected signing method: %v", token.Header["alg"])
		}
		return []byte(jwtSecret), nil
	})
	if err != nil {
		return nil, err
	}

	// Verify that the claims can be converted to *IJwtPayload and that the token is valid.
	if claims, ok := token.Claims.(*IJwtPayload); ok && token.Valid {
		return claims, nil
	}
	return nil, fmt.Errorf("invalid token")
}
