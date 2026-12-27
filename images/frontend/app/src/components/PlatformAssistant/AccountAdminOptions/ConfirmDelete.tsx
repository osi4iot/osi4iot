// The button that deletes or takes away something of an account, asking first
import { FC, ReactNode, useState } from "react";
import { toast } from "react-toastify";
import DeleteModal from "../../Tools/DeleteModal";
import { CardButton } from "../Utils/cardActions";
import { useAdminApi } from "../Utils/useAdminApi";

interface ConfirmDeleteProps {
    path: string;
    title: string;
    question: string;
    consequences: string;
    onDone: () => void;
    children: ReactNode;
}

const ConfirmDelete: FC<ConfirmDeleteProps> = ({ path, title, question, consequences, onDone, children }) => {
    const { send } = useAdminApi();
    const [busy, setBusy] = useState(false);
    const action = (hideModal: () => void) => {
        void send("delete", path).then((answer) => {
            setBusy(false);
            hideModal();
            if (answer.problem) return toast.error(answer.problem);
            toast.success(answer.data?.message);
            onDone();
        });
    };
    const [showModal] = DeleteModal(title, question, consequences, action, busy, () => setBusy(true));
    return (
        <CardButton type="button" $danger onClick={showModal}>
            {children}
        </CardButton>
    );
};

export default ConfirmDelete;
