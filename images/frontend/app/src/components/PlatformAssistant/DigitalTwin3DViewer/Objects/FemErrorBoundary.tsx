// A FEM mesh that cannot be drawn with the results it was given (those of another model, a message of another
// simulator…) is not drawn, and does not stop the viewer: it is tried again when the results change.
import { Component, ReactNode } from "react";

interface Props {
    // what the mesh is drawn with: when it changes, it is tried again
    resetKey: unknown;
    children: ReactNode;
}

class FemErrorBoundary extends Component<Props, { failed: boolean; resetKey: unknown }> {
    state = { failed: false, resetKey: this.props.resetKey };

    static getDerivedStateFromError() {
        return { failed: true };
    }

    static getDerivedStateFromProps(props: Props, state: { failed: boolean; resetKey: unknown }) {
        return props.resetKey !== state.resetKey ? { failed: false, resetKey: props.resetKey } : null;
    }

    componentDidCatch(error: Error) {
        console.error("FEM mesh not drawn:", error);
    }

    render() {
        return this.state.failed ? null : this.props.children;
    }
}

export default FemErrorBoundary;
