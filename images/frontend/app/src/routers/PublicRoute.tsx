import { FC, ReactElement } from "react";
import { Location, useLocation } from "react-router";
import { useIsUserAuth } from "../contexts/authContext";
import { AfterSignIn } from "./sessionRoutes";

interface PublicRouteProps {
	children: ReactElement;
}

// Once signed in (LoginPage does not navigate by itself): to choose the organization to work in, and from there to the
// private route it came from (state.from, of PrivateRoute)
export const PublicRoute: FC<PublicRouteProps> = ({ children }) => {
	const location = useLocation();
	const isUserAuth = useIsUserAuth();
	if (!isUserAuth) return children;
	const from = (location.state as { from?: Location } | null)?.from;
	return <AfterSignIn from={from} />;
};
