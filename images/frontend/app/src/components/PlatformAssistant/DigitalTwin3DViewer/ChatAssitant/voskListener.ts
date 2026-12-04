// Vosk in the browser for the background mode of the chat (wakeWord.ts): the microphone goes to a recognizer with a
// closed grammar, in a worker (WebAssembly). The worker and the .wasm are served at /vosk/ (vite.config.ts) and the
// models at /vosk/models/ (in the frontend image: fetch_vosk_models.sh); the worker keeps the model in IndexedDB, so it
// is downloaded once per version. The last seconds of audio are kept, to send to the speech to text of the pipeline a
// question said in the same breath as the wake phrase.
import { grammarOf, VOSK_MODELS, type WakeLanguage } from "./wakeWord";

export interface VoskWord {
    word: string;
    // seconds since the listener started
    start: number;
    end: number;
}

export interface VoskListenerOptions {
    lang: WakeLanguage;
    // an utterance ended (Vosk's endpoint)
    onResult: (text: string, words: VoskWord[]) => void;
    // what is being said, while it is said
    onPartial?: (text: string) => void;
}

export interface VoskListener {
    // the microphone, for the recording of the pipeline's speech to text to start without waiting
    stream: MediaStream;
    // while paused the audio does not go to the recognizer (the chat is listening or speaking)
    setPaused: (paused: boolean) => void;
    // the audio kept between these seconds, as a WAV file (null if it is no longer kept)
    audioBetween: (start: number, end: number) => Blob | null;
    // seconds since the listener started
    now: () => number;
    stop: () => void;
}

// seconds of audio kept
const KEEP_SECONDS = 30;
// the audio sent to the pipeline: 16 kHz and at most 25 s (under the 1 MB of a NATS message)
const WAV_RATE = 16000;
export const MAX_QUESTION_SECONDS = 25;

let clientPromise: { lang: WakeLanguage; promise: Promise<import("@lichess-org/vosk-browser").VoskClient> } | null = null;

// One worker and model for the page (they take some seconds to load, and the model tens of MB of memory)
const loadClient = (lang: WakeLanguage) => {
    if (clientPromise?.lang === lang) return clientPromise.promise;
    void clientPromise?.promise.then((client) => client.terminate()).catch(() => undefined);
    const promise = import("@lichess-org/vosk-browser").then(({ createVoskClient }) =>
        createVoskClient({
            modelUrl: new URL(`/vosk/models/${VOSK_MODELS[lang]}.tar.gz`, window.location.origin).toString(),
            workerUrl: "/vosk/vosk.worker.js",
            wasmUrl: new URL("/vosk/vosk.wasm", window.location.origin).toString(),
        }),
    );
    clientPromise = { lang, promise };
    promise.catch(() => {
        if (clientPromise?.promise === promise) clientPromise = null;
    });
    return promise;
};

export const voskSupported = () =>
    typeof window !== "undefined" &&
    typeof Worker !== "undefined" &&
    typeof WebAssembly !== "undefined" &&
    !!navigator.mediaDevices?.getUserMedia &&
    !!(window.AudioContext ?? (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext);

const encodeWav = (samples: Float32Array, sampleRate: number): Blob => {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const text = (offset: number, s: string) => [...s].forEach((ch, i) => view.setUint8(offset + i, ch.charCodeAt(0)));
    text(0, "RIFF");
    view.setUint32(4, 36 + samples.length * 2, true);
    text(8, "WAVE");
    text(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    text(36, "data");
    view.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Blob([buffer], { type: "audio/wav" });
};

export const startVoskListener = async (options: VoskListenerOptions): Promise<VoskListener> => {
    const [client, stream] = await Promise.all([
        loadClient(options.lang),
        navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        }),
    ]);
    const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const context = new AudioCtx();
    // turned on from a click: the context can run (else it would wait for one)
    if (context.state === "suspended") await context.resume().catch(() => undefined);
    const sampleRate = context.sampleRate;

    const recognizer = new client.KaldiRecognizer(sampleRate, grammarOf(options.lang));
    recognizer.setWords(true);
    // Vosk counts the time of the words from the audio it was given: the samples fed are counted to know where they are
    recognizer.on("result", (message) => {
        if (message.event !== "result") return;
        const words = (message.result.result ?? []).map((w) => ({ word: w.word, start: w.start + offset, end: w.end + offset }));
        if (message.result.text) options.onResult(message.result.text, words);
    });
    recognizer.on("partialresult", (message) => {
        if (message.event === "partialresult" && message.result.partial) options.onPartial?.(message.result.partial);
    });

    // the last KEEP_SECONDS of audio, in a ring
    const ring = new Float32Array(Math.ceil(KEEP_SECONDS * sampleRate));
    let written = 0; // samples ever written
    let fed = 0; // samples given to the recognizer since it last started
    // seconds of the recognizer's time 0 on the listener's clock (it restarts its count when it is paused)
    let offset = 0;
    let paused = false;

    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(4096, 1, 1);
    processor.onaudioprocess = (event) => {
        const data = event.inputBuffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) ring[(written + i) % ring.length] = data[i];
        written += data.length;
        if (paused) return;
        try {
            recognizer.acceptWaveformFloat(new Float32Array(data), sampleRate);
            fed += data.length;
        } catch (error) {
            console.warn("Vosk: acceptWaveform failed", error);
        }
    };
    source.connect(processor);
    // a ScriptProcessor only runs connected to the output (it writes nothing: silence)
    processor.connect(context.destination);

    const now = () => written / sampleRate;

    return {
        stream,
        now,
        setPaused: (value) => {
            if (value === paused) return;
            paused = value;
            if (!paused) {
                // the recognizer goes on counting from the samples it was given: its next words are at now() - fed
                offset = now() - fed / sampleRate;
            } else {
                // what it was hearing ends there
                recognizer.retrieveFinalResult();
            }
        },
        audioBetween: (start, end) => {
            const from = Math.max(0, Math.floor(start * sampleRate));
            const to = Math.min(written, Math.ceil(Math.min(end, start + MAX_QUESTION_SECONDS) * sampleRate));
            if (to <= from || written - from > ring.length) return null;
            // to 16 kHz: the mean of the samples of each new one
            const step = sampleRate / WAV_RATE;
            const samples = new Float32Array(Math.floor((to - from) / step));
            for (let i = 0; i < samples.length; i++) {
                const a = from + Math.floor(i * step);
                const b = Math.max(a + 1, from + Math.floor((i + 1) * step));
                let sum = 0;
                for (let k = a; k < b; k++) sum += ring[k % ring.length];
                samples[i] = sum / (b - a);
            }
            return encodeWav(samples, WAV_RATE);
        },
        stop: () => {
            processor.onaudioprocess = null;
            source.disconnect();
            processor.disconnect();
            stream.getTracks().forEach((track) => track.stop());
            void context.close().catch(() => undefined);
            recognizer.remove();
        },
    };
};
