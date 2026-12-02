declare function postMessage(message:any): void;

const fetchFemResFile = () => {
    // eslint-disable-next-line no-restricted-globals
    self.onmessage = (event: MessageEvent<any>) => {
        const { urlFemResFile, accessToken } = event.data;
        const headers = {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
        };
        const request = new Request(urlFemResFile, {
            method: 'GET',
            headers: new Headers(headers)
        });

        // an answer that is not the file (404, 401...) is not results: the page is told, and does not keep it
        fetch(request)
            .then((resp) => (resp.ok ? resp.json() : { femResFileError: resp.status }))
            // with the file it is of: the page takes only the answer of the last one it asked for
            .then(femResData => {
                postMessage({ urlFemResFile, femResData });
            })
            .catch(() => {
                postMessage({ urlFemResFile, femResData: { femResFileError: "the file could not be read" } });
            });
    };
};

let code = fetchFemResFile.toString();
code = code.substring(code.indexOf("{") + 1, code.lastIndexOf("}"));

const blob = new Blob([code], { type: "application/javascript" });
const fetchFemResFileCode = URL.createObjectURL(blob);

export default fetchFemResFileCode;