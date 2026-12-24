package main

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"

	"log/slog"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/jwt/v2"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/micro"
	"github.com/nats-io/nkeys"
)

var nc *nats.Conn

func main() {
	if err := run(); err != nil {
		slog.Error("An error occurred", slog.String("error", err.Error()))
		os.Exit(1)
	}
}

func run() error {
	// Load the configuration
	config, err := LoadConfig()
	if err != nil {
		return fmt.Errorf("error loading config: %s", err)
	}

	dbpool := DBConnectionPool(config)
	defer dbpool.Close()

	authModel := NewAuthModel(dbpool)

	var connErr error
	nc, connErr = NatsConnection(config)
	if connErr != nil {
		return fmt.Errorf("error connecting to NATS: %s", connErr)
	}
	defer nc.Drain()
	slog.Info("Connected to NATS server successfully", slog.String("server", nc.ConnectedServerName()))

	// Parse the issuer account signing key.
	issuerKeyPair, err := nkeys.FromSeed([]byte(config.NatsIssuerSeed))
	if err != nil {
		return fmt.Errorf("error parsing issuer seed: %s", err)
	}

	// Parse the xkey seed if present.
	var curveKeyPair nkeys.KeyPair
	if len(config.NatsXkeySeed) > 0 {
		curveKeyPair, err = nkeys.FromCurveSeed([]byte(config.NatsXkeySeed))
		if err != nil {
			return fmt.Errorf("error parsing xkey seed: %s", err)
		}
	}

	// Build the list of infrastructure services for nkey authentication.
	infraServices := buildInfraServices(config)

	// Helper function to construct an authorization response.
	respondMsg := func(req micro.Request, userName, userNkey, serverId, userJwt, errMsg string) {
		if userNkey == "" {
			slog.Error("respondMsg called with empty userNkey", slog.String("error", errMsg))
			req.Error("401", errMsg, nil)
			return
		}

		rc := jwt.NewAuthorizationResponseClaims(userNkey)
		rc.Audience = serverId
		rc.Error = errMsg
		rc.Jwt = userJwt

		token, err := rc.Encode(issuerKeyPair)
		if err != nil {
			slog.Error("error encoding response JWT", slog.String("error", err.Error()))
			req.Respond(nil)
			return
		}

		data := []byte(token)

		xkey := req.Headers().Get("Nats-Server-Xkey")
		if len(xkey) > 0 {
			if curveKeyPair == nil {
				slog.Error("xkey header present but curveKeyPair is nil")
				req.Respond(nil)
				return
			}
			data, err = curveKeyPair.Seal(data, xkey)
			if err != nil {
				slog.Error("error encrypting response JWT", slog.String("error", err.Error()))
				req.Respond(nil)
				return
			}
		}

		if errMsg != "" {
			if userName == "" {
				userName = "unknown"
			}
			slog.Error("Failed authorization for", slog.String("username", userName), slog.String("errorMsg", errMsg))
		} else {
			slog.Info("Successful authorization for", slog.String("username", userName))
		}

		req.Respond(data)
	}

	// Define the message handler for the authorization request.
	msgHandler := func(req micro.Request) {
		// a panic while handling one request must not stop the service (nobody could log in to NATS): the
		// request is answered with an error and the service goes on
		defer func() {
			if r := recover(); r != nil {
				slog.Error("panic handling an authorization request", slog.Any("panic", r))
				req.Error("500", "internal error", nil)
			}
		}()
		var token []byte
		var err error

		// Check for Xkey header and decrypt
		xkey := req.Headers().Get("Nats-Server-Xkey")
		if len(xkey) > 0 {
			if curveKeyPair == nil {
				respondMsg(req, "", "", "", "", "xkey not supported")
				return
			}

			// Decrypt the message.
			token, err = curveKeyPair.Open(req.Data(), xkey)
			if err != nil {
				slog.Error("error decrypting message", slog.String("error", err.Error()))
				respondMsg(req, "", "", "", "", "error decrypting message")
				return
			}
		} else {
			token = req.Data()
		}

		// Decode the authorization request claims.
		rc, err := jwt.DecodeAuthorizationRequestClaims(string(token))
		if err != nil {
			respondMsg(req, "", "", "", "", err.Error())
			return
		}

		// Used for creating the auth response.
		userNkey := rc.UserNkey
		serverId := rc.Server.ID

		connOpts := rc.ConnectOptions

		var user *User = nil
		var group *Group = nil
		var svc *Service = nil

		userName := connOpts.Username
		password := connOpts.Password
		if userName != "" && password != "" && IsDeviceLogin(userName) {
			// a device of the asset graph (device.go): only its own topics
			perms, refused := authModel.AuthenticateDevice(userName, password)
			if refused != "" {
				slog.Warn("device refused", slog.String("username", userName), slog.String("reason", refused))
				respondMsg(req, userName, userNkey, serverId, "", refused)
				return
			}
			uc := jwt.NewUserClaims(rc.UserNkey)
			uc.Name = userName
			uc.Audience = "APP"
			uc.Permissions = perms
			vr := jwt.CreateValidationResults()
			uc.Validate(vr)
			if len(vr.Errors()) > 0 {
				respondMsg(req, userName, userNkey, serverId, "", "error validating device claims")
				return
			}
			ejwt, err := uc.Encode(issuerKeyPair)
			if err != nil {
				respondMsg(req, userName, userNkey, serverId, "", "error signing device JWT")
				return
			}
			respondMsg(req, userName, userNkey, serverId, ejwt, "")
			return
		}
		if userName != "" && password != "" {
			if len(userName) >= 4 && userName[:4] == "jwt_" {
				userName = userName[4:]
				jwtPayload, err := VerifyJWT(password, config.AccessTokenSecret)
				if err != nil || jwtPayload == nil || jwtPayload.Action != "access" {
					respondMsg(req, userName, userNkey, serverId, "", "invalid JWT")
					return
				}
				user, err = authModel.GetUserByUsernameOrEmail(jwtPayload.Email)
				if err != nil || user == nil {
					respondMsg(req, userName, userNkey, serverId, "", "user not found")
					return
				}
				if user.Username != userName {
					respondMsg(req, userName, userNkey, serverId, "", "Username does not match with jwt payload")
					return
				}
				if user.IsDisabled {
					respondMsg(req, userName, userNkey, serverId, "", "user disabled")
					return
				}

			} else {
				if len(userName) >= 6 && userName[:6] == "group_" {
					groupUid := userName[6:]
					group, err = authModel.GetGroupByUID(groupUid)
					if err != nil || group == nil {
						respondMsg(req, userName, userNkey, serverId, "", "group not found")
						return
					}
				} else if len(userName) >= 4 && userName[:4] == "svc_" {
					svciHash := userName[4:]
					svc, err = authModel.GetServiceByHash(svciHash)
					if err != nil || svc == nil {
						respondMsg(req, userName, userNkey, serverId, "", "service not found")
						return
					}
				}
				user, err = authModel.GetUserByUsernameOrEmail(userName)
				if err != nil || user == nil {
					slog.Warn("user not found", slog.String("username", userName), slog.Any("error", err))
					respondMsg(req, userName, userNkey, serverId, "", "user not found")
					return
				}

				if !VerifyPassword(password, user.PasswordHash, user.Salt) {
					respondMsg(req, user.Username, userNkey, serverId, "", "invalid credentials")
					return
				}
				if user.IsDisabled {
					respondMsg(req, user.Username, userNkey, serverId, "", "user disabled")
					return
				}
			}
		} else if rc.ConnectOptions.Nkey != "" {
			if infraSvc := findInfraServiceByNKey(connOpts, rc.ClientInformation.Nonce, infraServices); infraSvc != nil {
				uc := jwt.NewUserClaims(rc.UserNkey)
				uc.Name = infraSvc.Name
				uc.Audience = "APP"
				uc.Permissions = infraSvc.Permissions

				vr := jwt.CreateValidationResults()
				uc.Validate(vr)
				if len(vr.Errors()) > 0 {
					respondMsg(req, infraSvc.Name, userNkey, serverId, "", "error validating infra claims")
					return
				}

				ejwt, err := uc.Encode(issuerKeyPair)
				if err != nil {
					respondMsg(req, infraSvc.Name, userNkey, serverId, "", "error signing infra JWT")
					return
				}

				respondMsg(req, infraSvc.Name, userNkey, serverId, ejwt, "")
				return
			}

			user, err = authModel.GetUserByNatsNKey(rc.ConnectOptions.Nkey)
			if err != nil || user == nil {
				// answered as a refused authorization (with the user's nkey and the server), not as a service error
				respondMsg(req, "", userNkey, serverId, "", "error getting user by NKey")
				return
			}
			if user.IsDisabled {
				respondMsg(req, user.Username, userNkey, serverId, "", "user disabled")
				return
			}

			isValidSignature, err := authModel.VerifyNKeyAuth(connOpts, rc.ClientInformation.Nonce)
			if err != nil {
				respondMsg(req, user.Username, userNkey, serverId, "", "error verifying signature")
				return
			}
			if !isValidSignature {
				respondMsg(req, user.Username, userNkey, serverId, "", "invalid signature")
				return
			}

			userName = user.Username
			if len(userName) >= 6 && userName[:6] == "group_" {
				groupUid := userName[6:]
				group, err = authModel.GetGroupByUID(groupUid)
				if err != nil || group == nil {
					slog.Warn("group not found", slog.String("username", userName), slog.Any("error", err))
					respondMsg(req, userName, userNkey, serverId, "", "group not found")
					return
				}
			} else if len(userName) >= 4 && userName[:4] == "svc_" {
				svciHash := userName[4:]
				svc, err = authModel.GetServiceByHash(svciHash)
				if err != nil || svc == nil {
					slog.Warn("service not found", slog.String("username", userName), slog.Any("error", err))
					respondMsg(req, userName, userNkey, serverId, "", "service not found")
					return
				}
			}
		} else {
			respondMsg(req, "", userNkey, serverId, "", "no credentials provided")
			return
		}

		// Prepare a user JWT.
		uc := jwt.NewUserClaims(rc.UserNkey)
		authEntityUserName := user.GiveUserName()
		uc.Name = authEntityUserName

		// Audience contains the account in non-operator mode.
		uc.Audience = "APP"

		// Set the associated permissions if present.
		uc.Permissions = user.GetPermissions(authModel, group, svc)

		// Validate the claims.
		vr := jwt.CreateValidationResults()
		uc.Validate(vr)
		if len(vr.Errors()) > 0 {
			respondMsg(req, authEntityUserName, userNkey, serverId, "", "error validating claims")
			return
		}

		// Sign it with the issuer key since this is non-operator mode.
		ejwt, err := uc.Encode(issuerKeyPair)
		if err != nil {
			respondMsg(req, authEntityUserName, userNkey, serverId, "", "error signing user JWT")
			return
		}

		respondMsg(req, authEntityUserName, userNkey, serverId, ejwt, "")
	}

	// Create a service for auth callout with an endpoint binding to
	// the required subject. This allows for running multiple instances
	// to distribute the load, observe stats, and provide high availability.
	srv, err := micro.AddService(nc, micro.Config{
		Name:        "auth-callout",
		Version:     "0.0.1",
		Description: "Auth callout service.",
	})
	if err != nil {
		return err
	}

	g := srv.
		AddGroup("$SYS").
		AddGroup("REQ").
		AddGroup("USER")

	err = g.AddEndpoint("AUTH", micro.HandlerFunc(msgHandler))
	if err != nil {
		return err
	}

	slog.Info("auth callout service is running")

	go HealthCheck(dbpool)

	// Block and wait for interrupt.
	sigch := make(chan os.Signal, 1)
	signal.Notify(sigch, os.Interrupt)
	<-sigch

	return nil
}

func HealthCheck(dbpool *pgxpool.Pool) {
	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(rw http.ResponseWriter, r *http.Request) {
		// Verifica NATS
		if nc == nil || !nc.IsConnected() {
			rw.WriteHeader(http.StatusServiceUnavailable)
			io.WriteString(rw, "NATS not connected")
			return
		}
		// Verifica PostgreSQL
		if err := dbpool.Ping(r.Context()); err != nil {
			rw.WriteHeader(http.StatusServiceUnavailable)
			io.WriteString(rw, "DB not reachable")
			return
		}
		io.WriteString(rw, "Healthy")
	})
	if err := http.ListenAndServe(":3300", mux); err != nil {
		slog.Error("health check server stopped", slog.String("error", err.Error()))
	}
}
