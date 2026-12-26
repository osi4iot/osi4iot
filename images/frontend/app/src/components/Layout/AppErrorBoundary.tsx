import { Component, ErrorInfo, ReactNode } from "react";

// An error while drawing any page: without this React takes everything out and leaves the window empty. It says so, and
// how to go on.
class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
    state: { error: Error | null } = { error: null };

    static getDerivedStateFromError(error: Error) {
        return { error };
    }

    componentDidCatch(error: Error, info: ErrorInfo) {
        console.error("The page could not be shown:", error, info.componentStack);
    }

    render() {
        const { error } = this.state;
        if (!error) return this.props.children;
        return (
            <div role="alert" style={{ padding: 40, color: "white", fontFamily: "Roboto, Arial, sans-serif", fontSize: 15 }}>
                <h1 style={{ fontSize: 20 }}>This page could not be shown</h1>
                <p>What was not saved in it is lost. Reload it to go on.</p>
                <p style={{ color: "#9aa1aa" }}>{error.message}</p>
                <button type="button" style={{ padding: "9px 22px", cursor: "pointer" }} onClick={() => window.location.reload()}>
                    Reload
                </button>
            </div>
        );
    }
}

export default AppErrorBoundary;
