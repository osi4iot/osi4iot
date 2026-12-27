import passport from "passport";
import jwt from "jsonwebtoken";
import passportLocal from "passport-local";
import passportJwt from "passport-jwt";
import { getUserLoginDatadByEmailOrLogin, getUserdByEmailOrLogin } from "../components/user/userDAL";
import { verifyPassword } from "../utils/helpers/password";
import process_env from "./api_config";


const passportInitialize = () => {
	const LocalStrategy = passportLocal.Strategy;
	const JwtStrategy = passportJwt.Strategy;
	const { ExtractJwt } = passportJwt;

	passport.use(
		"local-login",
		new LocalStrategy(
			{
				usernameField: "emailOrLogin",
				passwordField: "password",
				passReqToCallback: true,
				session: false
			},
			async (req, emailOrLogin, password, done) => {
				let user;
				try {
					user = await getUserLoginDatadByEmailOrLogin(emailOrLogin);
					if (!user) {
						return done(null, false, { message: 'No user by that email or login' });
					}
				} catch (e) {
					return done(e);
				}

				const match = !user.isDisabled && (await verifyPassword(password, user.passwordHash));
				if (!match) {
					return done(null, false, { message: 'Not a matching password' });
				}

				return done(null, user as unknown as Express.User);

			}

		)
	);

	const algorithm = "HS256" as jwt.Algorithm;
	const optsAccessToken = {
		jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
		secretOrKey: process_env.ACCESS_TOKEN_SECRET,
		algorithms: [algorithm]
	};

	passport.use(
		"access_jwt",
		new JwtStrategy(
			optsAccessToken,
			// prettier-ignore
			async (jwtPayload, done) => {
				let user;
				try {
					user = await getUserdByEmailOrLogin(jwtPayload.email);
					if (!user || user.isDisabled || jwtPayload.action !== "access") {
						return done(null, false);
					}
					return done(null, user as unknown as Express.User);
				} catch (err) {
					return done(err, null); // Error in DB
				}
			}
		)
	);

	passport.use(
		"register_jwt",
		new JwtStrategy(
			optsAccessToken,
			// prettier-ignore
			async (jwtPayload, done) => {
				let user;
				try {
					user = await getUserdByEmailOrLogin(jwtPayload.email);
					if (!user || user.isDisabled || jwtPayload.action !== "registration") {
						return done(null, false);
					}
					return done(null, user);
				} catch (err) {
					return done(err, null); // Error in DB
				}
			}
		)
	);

	const optsRefreshToken = {
		jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
		secretOrKey: process_env.REFRESH_TOKEN_SECRET,
		algorithms: [algorithm]
	};

	passport.use(
		"refresh_jwt",
		new JwtStrategy(
			optsRefreshToken,
			// prettier-ignore
			async (jwtPayload, done) => {
				let user;
				try {
					user = await getUserdByEmailOrLogin(jwtPayload.email);
					if (!user || user.isDisabled || jwtPayload.action !== "refresh_token") {
						return done(null, false);
					}
					return done(null, user);
				} catch (err) {
					return done(err, null); // Error in DB
				}
			}
		)
	);
}

export default passportInitialize;
