interface File {
    Name: string;
    ContentType: string;
    Data: Uint8Array;
}

interface Message {
    payload: Record<string, any>;
    topic: string;
    contentType: string;
    jsonStructure: string;
    state: Record<string, any> | null;
    file: File | null;

    /* Methods */

    /* Returns the topic of the message. */
    GetTopic(): string;

    /* Returns the payload of the message. */
    GetPayload(): Record<string, any>;

    /* Returns the content type of the message. */
    GetContentType(): string;

    /* Returns the JSON structure of the message. */
    GetJsonStructure(): string;

    /* Returns the state of the message. */
    GetState(): Record<string, any> | null;

    /* Returns the file attached to the message, or null if none. */
    GetFile(): File | null;

    /* Returns true if the message has an attached file. */
    HasFile(): boolean;

    /* Returns true if the message's attached file is an image. */
    IsImage(): boolean;

    /* Returns the value of a field in the payload, or undefined if it doesn't exist. */

    GetFieldFromPayload(field: string): any | undefined;

    /* Returns the string value of a field in the payload, or undefined if it doesn't exist or isn't a string. */
    GetStringFromPayload(field: string): string | undefined;

    /* Returns the map value of a field in the payload, or undefined if it doesn't exist or isn't a map. */
    GetMapFromPayload(field: string): Record<string, any> | undefined;

    /* Clones the message, creating a deep copy of its payload and state. */
    Clone(): Message;

    /* Clears the attached file from the message. */
    ClearFile(): void;

    /* Returns the image attached to the message, or an error if there is no image or the file is not a valid image. */
    GetImage(): MutableImage | null;

    /* Attaches an image to the message with the given name and content type. */
    SetImage(img: MutableImage, name: string, contentType: string): void;

    /* Attaches audio data to the message with the given name and content type. */
    AttachAudio(data: Uint8Array, name: string, contentType: string): void;

    /* Returns a boolean indicating whether the message has an attached file. */
    HasFile(): boolean;

    /* Returns a boolean indicating whether the message's attached file is an image. */
    IsImage(): boolean;

    /* Sets the subject for replies to this message. */
    SetReplySubject(subject: string): void;

    /* Returns true if the message is a request (i.e., has a reply subject). */
    IsRequest(): boolean;
}

/** Logger instance */
interface Logger {
    /** Logs a simple message. */
    Msg(message: Message): void;

    /** Logs a formatted info message. */
    Infof(format: string, ...args: any[]): void;

    /** Logs a formatted warning (level "warning"): the script goes on. */
    Warnf(format: string, ...args: any[]): void;

    /** Logs a formatted error message. */
    Errorf(format: string, ...args: any[]): void;
}

/** Time instance */
interface Time {
    /** Add a duration to the time */
    Add(d: TimeDuration | number): Time;

    /** Subtract a duration from the time */
    Sub(t: Time): TimeDuration;

    /** Format the time */
    Format(layout: string): string;

    /** Returns Unix timestamp in seconds */
    Unix(): number;

    /** Returns Unix timestamp in milliseconds */
    UnixMilli(): number;

    /** Returns Unix timestamp in microseconds */
    UnixMicro(): number;

    /** Returns the hour [0,23] */
    Hour(): number;

    /** Returns the minute [0,59] */
    Minute(): number;

    /** Returns the second [0,59] */
    Second(): number;

    /** Returns the year */
    Year(): number;

    /** Returns the month */
    Month(): TimeMonth;

    /** Returns the day */
    Day(): number;

    /** Returns the weekday */
    Weekday(): TimeWeekday;

    /** Check if time is before t */
    Before(t: Time): boolean;

    /** Check if time is after t */
    After(t: Time): boolean;

    /** Check if time equals t */
    Equal(t: Time): boolean;

    /** Check if time is zero */
    IsZero(): boolean;

    /** Returns time in a location */
    In(loc: TimeLocation): Time;

    /** Returns t in UTC */
    UTC(): Time;

    /** Returns t in local time */
    Local(): Time;

    /** Returns ISO 8601 year and week number: [year, week] */
    ISOWeek(): number[];
}

/** TimePackage-level functions and constants */
interface TimePackage {
    /** Get the current time */
    Now(): Time;

    /** Parses a formatted string */
    Parse(layout: string, value: string): Time;

    /** Parse a duration string */
    ParseDuration(s: string): TimeDuration;

    /** Duration since a specific time */
    Since(t: Time): TimeDuration;

    /** Sleep for a duration */
    Sleep(d: TimeDuration | number): void;

    /** Duration until a specific time */
    Until(t: Time): TimeDuration;

    /** Current UTC time, in RFC3339 format */
    GetCurrentTime(): string;

    /** The time of now plus a duration (unlike Go's, it does not wait) */
    After(d: TimeDuration | number): Time;

    /** Channel that receives the time after a duration (Go's time.After) */
    AfterChan(d: TimeDuration | number): any;

    /** Channel that receives the time at each interval (Go's time.Tick) */
    TickChan(d: TimeDuration | number): any;

    /** Creates a time, in UTC. The months go from 1 (time.January) to 12 */
    Date(year: number, month: TimeMonth | number, day: number, hour: number, min: number, sec: number, nsec: number): Time;

    /** Parses a formatted string in a location (null if it cannot be parsed) */
    ParseInLocation(layout: string, value: string, loc: TimeLocation): Time;

    /** Time of a Unix timestamp, in seconds and nanoseconds */
    GetTimeFromUnix(sec: number, nsec: number): Time;

    /** Time of a Unix timestamp in microseconds */
    GetTimeFromUnixMicro(usec: number): Time;

    /** Time of a Unix timestamp in milliseconds */
    GetTimeFromUnixMilli(msec: number): Time;

    /** Turns a number of nanoseconds into a duration */
    CalculateDuration(d: TimeDuration | number): TimeDuration;

    /** Location by its name, as "Europe/Madrid" (null if there is none) */
    LoadLocation(name: string): TimeLocation;

    /** Location from the contents of a file of the IANA time zone database (null if it is not valid) */
    LoadLocationFromTZData(name: string, data: number[]): TimeLocation;

    /** Location with a fixed offset from UTC, in seconds */
    FixedZone(name: string, offset: number): TimeLocation;

    /** Creates an error of parsing */
    GetParseError(layout: string, value: string, layoutElem: string, valueElem: string, message: string): TimeParseError;

    /** RFC3339 time format */
    readonly RFC3339: string;

    /** RFC3339Nano time format */
    readonly RFC3339Nano: string;

    /** ANSIC time format */
    readonly ANSIC: string;

    /** Unix date format */
    readonly UnixDate: string;

    /** 01/02 03:04:05PM '06 -0700 */
    readonly Layout: string;

    /** Mon Jan 02 15:04:05 -0700 2006 */
    readonly RubyDate: string;

    /** 02 Jan 06 15:04 MST */
    readonly RFC822: string;

    /** 02 Jan 06 15:04 -0700 */
    readonly RFC822Z: string;

    /** Monday, 02-Jan-06 15:04:05 MST */
    readonly RFC850: string;

    /** Mon, 02 Jan 2006 15:04:05 MST */
    readonly RFC1123: string;

    /** Mon, 02 Jan 2006 15:04:05 -0700 */
    readonly RFC1123Z: string;

    /** 3:04PM */
    readonly Kitchen: string;

    /** Jan _2 15:04:05 */
    readonly Stamp: string;

    /** Jan _2 15:04:05.000 */
    readonly StampMilli: string;

    /** Jan _2 15:04:05.000000 */
    readonly StampMicro: string;

    /** Jan _2 15:04:05.000000000 */
    readonly StampNano: string;

    /** 2006-01-02 15:04:05 */
    readonly DateTime: string;

    /** 2006-01-02 */
    readonly DateOnly: string;

    /** 15:04:05 */
    readonly TimeOnly: string;

    /** One second duration */
    readonly Second: number;

    /** One minute duration */
    readonly Minute: number;

    /** One hour duration */
    readonly Hour: number;

    /** One millisecond duration */
    readonly Millisecond: number;

    /** One nanosecond duration */
    readonly Nanosecond: number;

    /** UTC location */
    readonly UTC: TimeLocation;

    /** Local location */
    readonly Local: TimeLocation;

    /** January month */
    readonly January: TimeMonth;

    /** February month */
    readonly February: TimeMonth;

    /** March month */
    readonly March: TimeMonth;

    /** April month */
    readonly April: TimeMonth;

    /** May month */
    readonly May: TimeMonth;

    /** June month */
    readonly June: TimeMonth;

    /** July month */
    readonly July: TimeMonth;

    /** August month */
    readonly August: TimeMonth;

    /** September month */
    readonly September: TimeMonth;

    /** October month */
    readonly October: TimeMonth;

    /** November month */
    readonly November: TimeMonth;

    /** December month */
    readonly December: TimeMonth;

    /** Monday weekday */
    readonly Monday: TimeWeekday;

    /** Tuesday weekday */
    readonly Tuesday: TimeWeekday;

    /** Wednesday weekday */
    readonly Wednesday: TimeWeekday;

    /** Thursday weekday */
    readonly Thursday: TimeWeekday;

    /** Friday weekday */
    readonly Friday: TimeWeekday;

    /** Saturday weekday */
    readonly Saturday: TimeWeekday;

    /** Sunday weekday */
    readonly Sunday: TimeWeekday;
}

/** TimeDuration instance */
interface TimeDuration {
    /** Duration in hours */
    Hours(): number;

    /** Duration in minutes */
    Minutes(): number;

    /** Duration in seconds */
    Seconds(): number;

    /** Duration in milliseconds */
    Milliseconds(): number;

    /** String representation */
    String(): string;

    /** Rounds the duration */
    Round(d: TimeDuration | number): TimeDuration;

    /** Absolute value */
    Abs(): TimeDuration;

    /** Truncate to multiple of d */
    Truncate(d: TimeDuration | number): TimeDuration;
}

/** TimeParseError instance */
interface TimeParseError {
    Layout: string;
    Value: string;
    LayoutElem: string;
    ValueElem: string;
    Message: string;

    /** Text of the error */
    Error(): string;
}

/** TimeLocation instance */
interface TimeLocation {
    /** Returns timezone name */
    String(): string;
}

/** TimeMonth instance */
interface TimeMonth {
    /** Returns month name */
    String(): string;
}

/** TimeWeekday instance */
interface TimeWeekday {
    /** Returns weekday name */
    String(): string;
}

/** Utils instance */
interface Utils {
    /** Get topic by reference */
    GetTopicByRef(topicRef: string): string;

    /** Get topic from message */
    GetTopicFromMessage(msg: Message): string;

    /** Get topic type from message */
    GetTopicTypeFromMessage(msg: Message): string;

    /** Get topic ref from message */
    GetTopicRefFromMessage(msg: Message): string;

    /** Get full topic from message */
    GetFullTopicFromMessage(msg: Message): string;

    /** Return nil */
    Nil(): any;

    /** A complex64 of Go, to give it to a function that takes one: the script cannot read it */
    GetComplex64(real: number, imag: number): any;

    /** A complex128 of Go, to give it to a function that takes one: the script cannot read it */
    GetComplex128(real: number, imag: number): any;
}

/** Http instance */
interface Http {
    /** GET request */
    Get(url: string): any;

    /** POST request */
    Post(url: string, data: any): any;

    /** PATCH request */
    Patch(url: string, data: any): any;

    /** DELETE request */
    Delete(url: string): any;

    /** GET with the key of a data provider that the organization may use (that of its account: Account admin › Providers), which the script does not see. provider: "openmeteo", with a url of https://<server>.open-meteo.com; without a key, the free service, for non-commercial use */
    GetWithProviderKey(provider: string, url: string): any;

    /** GET with JWT */
    GetWithJwt(url: string, token: string): any;

    /** POST with JWT */
    PostWithJwt(url: string, data: any, token: string): any;

    /** PATCH with JWT */
    PatchWithJwt(url: string, data: any, token: string): any;

    /** DELETE with JWT */
    DeleteWithJwt(url: string, token: string): any;
}

/** The memory of the scripts of this tab of the pipeline: no other tab reads it. While somebody moves the simulator for itself
 * ("Only me"), it is that of each person: what one keeps, another does not see. At most 1 MB for each; forgotten after 7 days without
 * use. The scripts of a View tab may write here, and not in kvStore. */
interface TabStore {
    /** Get string value */
    GetStringValue(key: string): string;

    /** Get number value */
    GetNumberValue(key: string): number;

    /** Get boolean value */
    GetBooleanValue(key: string): boolean;

    /** Get object value */
    GetObjectValue(key: string): any;

    /** Get array value */
    GetArrayValue(key: string): any[];

    /** Set a value. It throws an error if the tab would keep more than 1 MB */
    SetValue(key: string, value: any): void;

    /** Delete a value */
    DeleteEntry(key: string): void;

    /** Delete the values of the tab; those of the person, while it simulates */
    DeleteAllEntries(): void;

    /** Check key exists */
    ExistsKey(key: string): boolean;

    /** List the keys */
    ListKeys(): string[];
}

/** KvStore instance */
interface KvStore {
    /** Get string value */
    GetStringValue(key: string): string;

    /** Get number value */
    GetNumberValue(key: string): number;

    /** Get boolean value */
    GetBooleanValue(key: string): boolean;

    /** Get object value */
    GetObjectValue(key: string): any;

    /** Get array value */
    GetArrayValue(key: string): any[];

    /** Set a value */
    SetValue(key: string, value: any): void;

    /** Delete a value */
    DeleteEntry(key: string): void;

    /** Delete everything of the digital twin: the entries of the scripts, and also the state of the nodes (alarms, pending approvals,
     * Rainflow, OEE, batches…) and the chat history of all the users */
    DeleteAllEntries(): void;

    /** Delete the entries of the scripts of the digital twin, and nothing else */
    DeleteScriptEntries(): void;

    /** Check key exists */
    ExistsKey(key: string): boolean;

    /** List the keys of the scripts of the digital twin */
    ListKeys(): string[];
}

/** Yolo instance */
interface Yolo {
    /** Preprocesses image */
    Preprocess(pic: Image): number[];

    /** Postprocesses YOLO output */
    Postprocess(output: number[], w: number, h: number): YoloBoundingBox[];

    /** Draws bounding boxes */
    DrawBoundingBoxes(pic: Image, boxes: YoloBoundingBox[], fontSize: number, opacity: number): MutableImage;

    /** Returns YOLO class name */
    GetYoloClass(index: number): string;

    /** Returns YOLO color */
    GetYoloColor(index: number): ColorRGBA;

    /** Creates a bounding box */
    NewBoundingBox(x1: number, y1: number, x2: number, y2: number, confidence: number): YoloBoundingBox;

    /** Letterboxes a frame into a size x size YOLO input (aspect ratio kept, gray 114 padding, as Ultralytics).
     * Put data in payload.mlmInput and pass scale, padX, padY, width and height to PostprocessPose. */
    PreprocessLetterbox(pic: Image, size: number): YoloLetterboxInput;

    /** Decodes the output of a YOLO pose model with per-class NMS: a raw export ([1, 4 + classes + keypoints x 3, anchors])
     * or one with the NMS inside the graph ([1, 300, 6 + keypoints x 3], see endToEnd).
     * Boxes and keypoints come back in pixels of the original frame. */
    PostprocessPose(output: number[], opts: YoloPoseOptions): YoloPoseDetection[];

    /** Draws the boxes and the keypoints (visibility >= minKptConf), numbered from 0 */
    DrawPoseDetections(
        pic: Image,
        dets: YoloPoseDetection[],
        fontSize: number,
        opacity: number,
        minKptConf: number,
    ): MutableImage;

    /** Writes text in white on a dark band whose top-left corner is (x, y) */
    DrawLabel(pic: Image, x: number, y: number, text: string, fontSize: number): MutableImage;
}

interface YoloLetterboxInput {
    /** 1x3xSizexSize tensor (RGB, planar, 0..1) for the MlModel node */
    data: number[];
    size: number;
    /** The frame was scaled by scale and placed at (padX, padY) */
    scale: number;
    padX: number;
    padY: number;
    /** Size of the original frame */
    width: number;
    height: number;
}

interface YoloPoseOptions {
    /** Size of the original frame (required) */
    width: number;
    height: number;
    /** From PreprocessLetterbox; without scale the frame is taken as stretched (Preprocess) */
    scale?: number;
    padX?: number;
    padY?: number;
    /** Model input size (640) */
    inputSize?: number;
    /** Class names in the order of the model */
    classNames?: string[];
    /** Number of classes (default: classNames.length, or deduced from the output size) */
    numClasses?: number;
    /** Keypoints per detection (required) */
    numKeypoints: number;
    /** 2 (x, y) or 3 (x, y, visibility); 3 by default */
    kptDims?: number;
    /** Minimum class score (0.25) */
    confThreshold?: number;
    /** IoU of the NMS (0.7) */
    iouThreshold?: number;
    /** Maximum detections (300) */
    maxDetections?: number;
    /** NMS over all classes together (false) */
    classAgnostic?: boolean;
    /** Keep only the best detection of each class (false) */
    bestPerClass?: boolean;
    /** The export has the NMS inside the graph (Ultralytics nms=True or end2end): rows [x1, y1, x2, y2, conf, class,
     * keypoints...]. Deduced from the output size when not given */
    endToEnd?: boolean;
}

interface YoloPoseKeypoint {
    X: number;
    Y: number;
    /** Visibility score 0..1 */
    Conf: number;
}

interface YoloPoseDetection {
    Label: string;
    ClassId: number;
    Confidence: number;
    X1: number;
    Y1: number;
    X2: number;
    Y2: number;
    Keypoints: YoloPoseKeypoint[];
}

/** YoloBoundingBox instance */
interface YoloBoundingBox {
    /** Returns intersection area */
    Intersection(box: YoloBoundingBox): number;

    /** Returns IoU */
    Iou(box: YoloBoundingBox): number;

    /** Returns rectangle area */
    RectArea(box: YoloBoundingBox): number;

    /** Converts to rectangle */
    ToRect(box: YoloBoundingBox): ImageRectangle;

    /** Returns union area */
    Union(box: YoloBoundingBox): number;
}

type ExtrapolationMode = "zero" | "constant" | "linear";

/** Dsp instance */
interface DSP {
    /** Computes the PSD (unit^2/Hz) with Welch's method; the mean of each window is removed */
    WelchPSD(x: number[], cfg: DspWelchConfig): [number[], number[], number];

    /** Welch PSD over the pieces of a signal (SplitToUniform): the windows of all pieces are averaged */
    WelchPSDPieces(pieces: number[][], cfg: DspWelchConfig): [number[], number[], number];

    /** Splits sorted samples at gaps longer than maxGap (s) and resamples each piece of at least minLen samples at fs */
    SplitToUniform(times: number[], values: number[], fs: number, maxGap: number, minLen: number): number[][];

    /** Creates WelchConfig with defaults */
    GetDefaultWelchConfig(fs: number): DspWelchConfig;

    /** Returns a WelchConfig (maxFreq 0: up to Nyquist); an invalid one reports all its problems */
    GetWelchConfig(
        fs: number,
        winLen: number,
        overlap: number,
        nfft: number,
        zeroPad: boolean,
        minFreq: number,
        maxFreq: number,
        minProm: number,
        minDist: number,
        smoothBins: number,
    ): DspWelchConfig;

    /** Detects peaks in Welch PSD */
    FindWelchPeaks(freq: number[], psd: number[], df: number, cfg: DspWelchConfig): DspPeak[];

    /** Returns InterpolationConfig */
    GetInterpolationConfig(
        targetFs: number,
        startTime: number,
        endTime: number,
        extrapolMode: ExtrapolationMode,
    ): DspInterpolationConfig;

    /** Interpolates to uniform grid */
    InterpolateToUniform(times: number[], values: number[], config: DspInterpolationConfig): number[];

    /** Sorts time series data */
    SortTimeSeriesData(times: number[], values: number[]): [number[], number[]];

    /** Removes the linear trend and returns the result (the script gets a copy: use x = DetrendInPlace(x)) */
    DetrendInPlace(x: number[]): number[];

    /** Estimates the sampling rate: "min", "median" or "mean" of the intervals (repeated times ignored) */
    EstimateUniformSamplingRate(times: number[], method: string): number;

    /** n, mean, std (n-1), rms, min, max, skewness and kurtosis (3 for a normal distribution) */
    Moments(x: number[]): DspMoments;

    /** Percentile of x (p in 0..100, linear interpolation; x is not modified) */
    Percentile(x: number[], p: number): number;

    /** Rainflow cycles of a record (ASTM E1049; the residue as half cycles); gate: smaller reversals ignored */
    Rainflow(x: number[], gate: number): DspCycle[];

    /** DNV-RP-C203 S-N curve: B1, B2, C, C1, C2, D, E, F, F1, F3, G, W1, W2, W3; "air" or "seawater_cp" */
    GetDNVCurve(category: string, environment: "air" | "seawater_cp"): DspSNCurve;

    /** Custom S-N curve: lines [m1, logA1, m2, logA2, ...] (log N = logA - m log S); cutoff 0: none */
    GetSNCurve(lines: number[], cutoff: number): DspSNCurve;

    /** The curve with SCF, thickness correction ((t/tRef)^k, tRef 0: 25 mm; k 0: the curve's) and DFF (0: 1) */
    WithSNCorrections(curve: DspSNCurve, scf: number, t: number, tRef: number, k: number, dff: number): DspSNCurve;

    /** Palmgren-Miner damage of the cycles */
    MinerDamage(cycles: DspCycle[], curve: DspSNCurve): number;

    /** Cycles to failure of a stress range (Infinity below the cutoff) */
    CyclesToFailure(stressRange: number, curve: DspSNCurve): number;

    /** Cycles counted in bins of the given width */
    RangeHistogram(cycles: DspCycle[], width: number): { From: number; To: number; Count: number }[];

    /** Vibration features of a block sampled at fs (null if it has fewer than 16 samples) */
    VibrationFeatures(x: number[], fs: number): DspVibrationFeatures | null;

    /** As VibrationFeatures, with the Welch window (0: auto), bands [from1, to1, ...] Hz (named "from-to") and the
     * velocity RMS (mm/s) of an acceleration over [velFrom, velTo] Hz (accelToMS2: 1 m/s², 9.80665 g) */
    VibrationFeaturesWithOptions(
        x: number[],
        fs: number,
        segmentLength: number,
        bands: number[],
        velFrom: number,
        velTo: number,
        accelToMS2: number,
    ): DspVibrationFeatures | null;

    /** Judges every sample: "zscore", "ewma" or "iqr"; 0: the default window (100), threshold (3; IQR 1.5),
     * lambda (0.2) and warm-up (30) */
    DetectAnomalies(
        x: number[],
        method: "zscore" | "ewma" | "iqr",
        window: number,
        threshold: number,
        lambda: number,
        warmup: number,
    ): DspAnomalyResult[];

    /** Least-squares line y = Intercept + Slope·x (at least 3 points) */
    FitLinear(x: number[], y: number[]): DspLinearFit | null;

    /** Time from xNow until the trend ("linear" or "exponential") reaches the threshold (rising: the indicator
     * grows towards it), with a band from the slope's uncertainty (about 95 %); in the units of x */
    EstimateRUL(
        x: number[],
        y: number[],
        model: "linear" | "exponential",
        threshold: number,
        rising: boolean,
        xNow: number,
    ): DspRULEstimate | null;
}

interface DspLinearFit {
    N: number;
    Intercept: number;
    Slope: number;
    SlopeSE: number;
    ResidualSD: number;
    R2: number;
    XMean: number;
    YMean: number;
}

/** Status "degrading", "stable" or "exceeded"; RUL and RULLow NaN when not degrading, RULHigh Infinity when the
 * slope may be flat */
interface DspRULEstimate {
    Model: string;
    Fit: DspLinearFit;
    Current: number;
    Rate: number;
    Status: "degrading" | "stable" | "exceeded";
    RUL: number;
    RULLow: number;
    RULHigh: number;
    Rising: boolean;
    Threshold: number;
}

interface DspMoments {
    N: number;
    Mean: number;
    Std: number;
    RMS: number;
    Min: number;
    Max: number;
    Skewness: number;
    Kurtosis: number;
}

/** A rainflow cycle: Count 1 (full) or 0.5 (half) */
interface DspCycle {
    Range: number;
    Mean: number;
    Count: number;
}

interface DspSNCurve {
    Name: string;
    Lines: { M: number; LogA: number }[];
    Cutoff: number;
    SCF: number;
    T: number;
    TRef: number;
    K: number;
    DFF: number;
}

interface DspVibrationFeatures {
    Samples: number;
    DurationS: number;
    Mean: number;
    Std: number;
    RMS: number;
    Peak: number;
    PeakToPeak: number;
    CrestFactor: number;
    Kurtosis: number;
    Skewness: number;
    ShapeFactor: number;
    Impulse: number;
    Bands: Record<string, number> | null;
    Dominant: DspPeak | null;
    Peaks: DspPeak[] | null;
    VelocityRMS: number | null;
    ResolutionHz: number;
}

interface DspAnomalyResult {
    Method: string;
    Ready: boolean;
    IsAnomaly: boolean;
    Score: number | null;
    Lower: number | null;
    Upper: number | null;
    Baseline: number | null;
    EWMA: number | null;
    Reason: string;
}

/** DspWelchConfig instance */
interface DspWelchConfig {
    /* Frequency resolution in Hz of the PSD estimate */
    Fs: number;

    /* Number of samples per window (e.g. ≈ Fs * window_duration) */
    WinLen: number;

    /* Fraction of overlap between windows (0.0..0.95) */
    Overlap: number;

    /* Number of FFT points (>= WinLen; if 0 => smallest 2^k >= WinLen) */
    NFFT: number;

    /* If true, use NFFT>=WinLen (recommended) */
    ZeroPadToNFFT: boolean;

    /* Min frequency of the band of interest [Hz], 0 to ignore */
    MinFreq: number;

    /* Max frequency of the band of interest [Hz], 0 to ignore */
    MaxFreq: number;

    /* Minimum prominence of peaks in dB, e.g., 6..12 dB */
    MinProminenceDB: number;

    /* Minimum separation between peaks in Hz */
    MinDistanceHz: number;

    /* Local median smoothing window size in bins (odd), e.g., 9..21 */
    SmoothBins: number;
}

/** DspPeak instance */
interface DspPeak {
    /* Frequency of the peak in Hz (interpolated) */
    Freq: number;

    /* Power of the peak in PSD units (e.g., μV^2/Hz) */
    Power: number;

    /* Power of the peak in dB (10*log10(PSD)) */
    PowerdB: number;

    /* Prominence of the peak in dB relative to local background */
    PromdB: number;

    /* -3 dB bandwidth of the peak in Hz */
    BandwidthHz: number;

    /* Quality factor of the peak (f0 / BW) */
    Q: number;

    /* Damping ratio of the peak (≈ 1/(2Q)) */
    Zeta: number;

    /* Bin index of the peak (for traceability) */
    Idx: number;
}

/** DspInterpolationConfig instance */
interface DspInterpolationConfig {
    /* Target sampling rate in Hz */
    TargetFs: number;

    /* Start time for interpolation (0 for automatic) */
    StartTime: number;

    /* End time for interpolation (0 for automatic) */
    EndTime: number;

    /* Extrapolation mode for out-of-bounds values: "zero", "constant", "linear" */
    ExtrapolMode: ExtrapolationMode;
}

interface Image {
    ColorModel(): ColorModel;
    Bounds(): ImageRectangle;
    At(x: number, y: number): Color;
}

interface MutableImage extends Image {
    Set(x: number, y: number, c: Color): void;
}

interface Color {
    RGBA(): number[];
}

interface ColorModel {
    Convert(c: Color): Color;
}

type ImageFormat = "png" | "jpg" | "jpeg" | "gif";

declare class ImagePackage {
    /** Decodes a base64-encoded image. */
    DecodeImageFromBase64(base64String: string): MutableImage;

    /** Encodes an image to a base64 string. */
    EncodeImageToBase64(img: Image, format: ImageFormat, quality: number): string;

    // ── Constructors ───────────────────────────────────────────────────────────
    /** Creates a new RGBA image with the given bounds. */
    NewRGBA(r: ImageRectangle): ImageRGBA;

    /** Creates a new RGBA64 image with the given bounds. */
    NewRGBA64(r: ImageRectangle): ImageRGBA64;

    /** Creates a new NRGBA image with the given bounds. */
    NewNRGBA(r: ImageRectangle): ImageNRGBA;

    /** Creates a new NRGBA64 image with the given bounds. */
    NewNRGBA64(r: ImageRectangle): ImageNRGBA64;

    /** Creates a new Alpha image with the given bounds. */
    NewAlpha(r: ImageRectangle): ImageAlpha;

    /** Creates a new Alpha16 image with the given bounds. */
    NewAlpha16(r: ImageRectangle): ImageAlpha16;

    /** Creates a new CMYK image with the given bounds. */
    NewCMYK(r: ImageRectangle): ImageCMYK;

    /** Creates a new Gray image with the given bounds. */
    NewGray(r: ImageRectangle): ImageGray;

    /** Creates a new Gray16 image with the given bounds. */
    NewGray16(r: ImageRectangle): ImageGray16;

    /** Creates a new YCbCr image with the given bounds and subsampling ratio: 0 (4:4:4), 1 (4:2:2), 2 (4:2:0), 3 (4:4:0), 4 (4:1:1) or 5 (4:1:0). */
    NewYCbCr(r: ImageRectangle, subsampleRatio: ImageYCbCrSubsampleRatio | number): ImageYCbCr;

    /** Creates a new NYCbCrA image with the given bounds and subsampling ratio: 0 (4:4:4), 1 (4:2:2), 2 (4:2:0), 3 (4:4:0), 4 (4:1:1) or 5 (4:1:0). */
    NewNYCbCrA(r: ImageRectangle, subsampleRatio: ImageYCbCrSubsampleRatio | number): ImageNYCbCrA;

    /** Creates a new Uniform image of the given color. */
    NewUniform(c: Color): ImageUniform;

    /** Creates a new Paletted image with the given bounds and palette. */
    NewPaletted(r: ImageRectangle, p: Color[] | ColorPalette): ImagePaletted;

    // ── Utility functions ──────────────────────────────────────────────────────

    /** Creates a Rectangle with the given corner coordinates. */
    Rect(x0: number, y0: number, x1: number, y1: number): ImageRectangle;

    /** Creates a Point with the given coordinates. */
    Point(x: number, y: number): ImagePoint;

    /** Turns an image into the [R…, G…, B…] values of a neural network, from 0 to 1. channelSize is imgWidth x imgHeight. */
    PixelsConvertion(pic: Image, channelSize: number, imgWidth: number, imgHeight: number): number[];

    /** Interpolation function of Resize and Thumbnail. */
    GetInterpolationFunction(method: "NearestNeighbor" | "Bilinear" | "Bicubic" | "MitchellNetravali" | "Lanczos2" | "Lanczos3"): ImageInterpolation;

    /** Resizes an image. With a width or a height of 0, it keeps the proportions. */
    Resize(pic: Image, width: number, height: number, interp: ImageInterpolation): Image;

    /** Reduces an image, with its proportions, to fit in a size. */
    Thumbnail(maxWidth: number, maxHeight: number, src: Image, interp: ImageInterpolation): Image;

    /** Operation of Draw and DrawMask. */
    GetDrawOp(op: "Over" | "Src"): ImageDrawOp;

    /** Draws src, from its point sp, in the rectangle r of dst. */
    Draw(dst: MutableImage, r: ImageRectangle, src: Image, sp: ImagePoint, op: ImageDrawOp): void;

    /** Draws src, from its point sp, in the rectangle r of dst, through a mask, from its point mp. */
    DrawMask(dst: MutableImage, r: ImageRectangle, src: Image, sp: ImagePoint, mask: Image, mp: ImagePoint, op: ImageDrawOp): void;

    /* UniformBlack is a uniform image of black. */
    readonly UniformBlack: ImageUniform;

    /* UniformWhite is a uniform image of white. */
    readonly UniformWhite: ImageUniform;

    /* UniformTransparent is a uniform image of transparent black. */
    readonly UniformTransparent: ImageUniform;

    /* UniformOpaque is a uniform image of opaque white. */
    readonly UniformOpaque: ImageUniform;
}

/** Interpolation function, of GetInterpolationFunction */
type ImageInterpolation = any;

/** Operation of drawing, of GetDrawOp */
type ImageDrawOp = any;

/** image.Rectangle instance */
declare class ImageRectangle {
    Min: ImagePoint;
    Max: ImagePoint;

    /** Returns the width of the rectangle. */
    Dx(): number;

    /** Returns the height of the rectangle. */
    Dy(): number;

    /** Returns the rectangle's size as a Point. */
    Size(): ImagePoint;

    /** Translates the rectangle by the given point. */
    Add(p: ImagePoint): ImageRectangle;

    /** Translates the rectangle by the negation of the given point. */
    Sub(p: ImagePoint): ImageRectangle;

    /** Returns the smallest rectangle containing both rectangles. */
    Union(s: ImageRectangle): ImageRectangle;

    /** Returns the largest rectangle contained by both rectangles. */
    Intersect(s: ImageRectangle): ImageRectangle;

    /** Returns the rectangle inset by n on each side. */
    Inset(n: number): ImageRectangle;

    /** Reports whether the rectangle is empty. */
    Empty(): boolean;

    /** Reports whether r and s are equal. */
    Eq(s: ImageRectangle): boolean;

    /** Reports whether r overlaps s. */
    Overlaps(s: ImageRectangle): boolean;

    /** Reports whether every point in r is in s. */
    In(s: ImageRectangle): boolean;

    /** Returns the smallest canonical rectangle with the same extent. */
    Canon(): ImageRectangle;

    /** Returns a string representation of the rectangle. */
    String(): string;
}

/** image.Point instance */
declare class ImagePoint {
    X: number;

    Y: number;

    /** Returns the vector sum of p and q. */
    Add(q: ImagePoint): ImagePoint;

    /** Returns the vector difference of p and q. */
    Sub(q: ImagePoint): ImagePoint;

    /** Returns the vector p scaled by k. */
    Mul(k: number): ImagePoint;

    /** Returns the vector p divided by k. */
    Div(k: number): ImagePoint;

    /** Reports whether p is within r. */
    In(r: ImageRectangle): boolean;

    /** Returns the point q in r closest to p. */
    Mod(r: ImageRectangle): ImagePoint;

    /** Reports whether p and q are equal. */
    Eq(q: ImagePoint): boolean;

    /** Returns a string representation of the point. */
    String(): string;
}

/** image.YCbCrSubsampleRatio instance */
interface ImageYCbCrSubsampleRatio {
    /** Returns a string representation of the subsample ratio. */
    String(): string;
}

/** image.RGBA instance — in-memory image with At method returning color.RGBA values */
declare class ImageRGBA implements MutableImage {
    /** Returns the RGBA color of the pixel at (x, y). */
    At(x: number, y: number): Color;

    /** Returns the bounds of the image. */
    Bounds(): ImageRectangle;

    /** Returns the color model of the image. */
    ColorModel(): ColorModel;

    /** Reports whether the image is fully opaque. */
    Opaque(): boolean;

    /** Returns the index of the first element of Pix for the pixel at (x, y). */
    PixOffset(x: number, y: number): number;

    /** Returns the RGBA64 color of the pixel at (x, y). */
    RGBA64At(x: number, y: number): ColorRGBA64;

    /** Returns the RGBA color of the pixel at (x, y). */
    RGBAAt(x: number, y: number): ColorRGBA;

    /** Sets the pixel at (x, y) to the given color. */
    Set(x: number, y: number, c: Color): void;

    /** Sets the RGBA pixel at (x, y). */
    SetRGBA(x: number, y: number, c: ColorRGBA): void;

    /** Sets the RGBA64 pixel at (x, y). */
    SetRGBA64(x: number, y: number, c: ColorRGBA64): void;

    /** Returns a sub-image sharing pixels with the original. */
    SubImage(r: ImageRectangle): Image;
}

/** image.RGBA64 instance — in-memory image with At method returning color.RGBA64 values */
declare class ImageRGBA64 implements MutableImage {
    /** Returns the RGBA64 color of the pixel at (x, y). */
    At(x: number, y: number): Color;

    /** Returns the bounds of the image. */
    Bounds(): ImageRectangle;

    /** Returns the color model of the image. */
    ColorModel(): ColorModel;

    /** Reports whether the image is fully opaque. */
    Opaque(): boolean;

    /** Returns the index of the first element of Pix for the pixel at (x, y). */
    PixOffset(x: number, y: number): number;

    /** Returns the specific RGBA64 color of the pixel at (x, y). */
    RGBA64At(x: number, y: number): ColorRGBA64;

    /** Sets the pixel at (x, y) to the given color. */
    Set(x: number, y: number, c: Color): void;

    /** Sets the RGBA64 pixel at (x, y). */
    SetRGBA64(x: number, y: number, c: ColorRGBA64): void;

    /** Returns a sub-image sharing pixels with the original. */
    SubImage(r: ImageRectangle): Image;
}

/** image.NRGBA instance — in-memory image with At method returning non-alpha-premultiplied RGBA values */
declare class ImageNRGBA implements MutableImage {
    /** Returns the RGBA64 color of the pixel at (x, y). */
    At(x: number, y: number): Color;

    /** Returns the bounds of the image. */
    Bounds(): ImageRectangle;

    /** Returns the color model of the image. */
    ColorModel(): ColorModel;

    /** Reports whether the image is fully opaque. */
    Opaque(): boolean;

    /** Returns the index of the first element of Pix for the pixel at (x, y). */
    PixOffset(x: number, y: number): number;

    /** Returns the specific RGBA64 color of the pixel at (x, y). */
    RGBA64At(x: number, y: number): ColorRGBA64;

    /** Sets the pixel at (x, y) to the given color. */
    Set(x: number, y: number, c: Color): void;

    /** Sets the NRGBA pixel at (x, y). */
    SetNRGBA(x: number, y: number, c: ColorNRGBA): void;

    /** Sets the RGBA64 pixel at (x, y). */
    SetRGBA64(x: number, y: number, c: ColorRGBA64): void;

    /** Returns a sub-image sharing pixels with the original. */
    SubImage(r: ImageRectangle): Image;
}

/** image.NRGBA64 instance — in-memory image with At method returning 64-bit non-alpha-premultiplied RGBA values */
declare class ImageNRGBA64 implements MutableImage {
    /** Returns the RGBA64 color of the pixel at (x, y). */
    At(x: number, y: number): Color;

    /** Returns the bounds of the image. */
    Bounds(): ImageRectangle;

    /** Returns the color model of the image. */
    ColorModel(): ColorModel;

    /** Reports whether the image is fully opaque. */
    Opaque(): boolean;

    /** Returns the index of the first element of Pix for the pixel at (x, y). */
    PixOffset(x: number, y: number): number;

    /** Returns the specific RGBA64 color of the pixel at (x, y). */
    RGBA64At(x: number, y: number): ColorRGBA64;

    /** Sets the pixel at (x, y) to the given color. */
    Set(x: number, y: number, c: Color): void;

    /** Sets the NRGBA64 pixel at (x, y). */
    SetNRGBA64(x: number, y: number, c: ColorNRGBA64): void;

    /** Sets the RGBA64 pixel at (x, y). */
    SetRGBA64(x: number, y: number, c: ColorRGBA64): void;

    /** Returns a sub-image sharing pixels with the original. */
    SubImage(r: ImageRectangle): Image;
}

/** image.Alpha instance — in-memory image with At method returning color.Alpha values */
declare class ImageAlpha implements MutableImage {
    /** Returns the Alpha color of the pixel at (x, y). */
    AlphaAt(x: number, y: number): ColorAlpha;

    /** Returns the RGBA64 color of the pixel at (x, y). */
    At(x: number, y: number): Color;

    /** Returns the bounds of the image. */
    Bounds(): ImageRectangle;

    /** Returns the color model of the image. */
    ColorModel(): ColorModel;

    /** Reports whether the image is fully opaque. */
    Opaque(): boolean;

    /** Returns the index of the first element of Pix for the pixel at (x, y). */
    PixOffset(x: number, y: number): number;

    /** Returns the specific RGBA64 color of the pixel at (x, y). */
    RGBA64At(x: number, y: number): ColorRGBA64;

    /** Sets the pixel at (x, y) to the given color. */
    Set(x: number, y: number, c: Color): void;

    /** Sets the Alpha pixel at (x, y). */
    SetAlpha(x: number, y: number, c: ColorAlpha): void;

    /** Sets the RGBA64 pixel at (x, y). */
    SetRGBA64(x: number, y: number, c: ColorRGBA64): void;

    /** Returns a sub-image sharing pixels with the original. */
    SubImage(r: ImageRectangle): Image;
}

/** image.Alpha16 instance — in-memory image with At method returning color.Alpha16 values */
declare class ImageAlpha16 implements MutableImage {
    /** Returns the Alpha16 color of the pixel at (x, y). */
    Alpha16At(x: number, y: number): ColorAlpha16;

    /** Returns the RGBA64 color of the pixel at (x, y). */
    At(x: number, y: number): Color;

    /** Returns the bounds of the image. */
    Bounds(): ImageRectangle;

    /** Returns the color model of the image. */
    ColorModel(): ColorModel;

    /** Reports whether the image is fully opaque. */
    Opaque(): boolean;

    /** Returns the index of the first element of Pix for the pixel at (x, y). */
    PixOffset(x: number, y: number): number;

    /** Returns the specific RGBA64 color of the pixel at (x, y). */
    RGBA64At(x: number, y: number): ColorRGBA64;

    /** Sets the pixel at (x, y) to the given color. */
    Set(x: number, y: number, c: Color): void;

    /** Sets the Alpha16 pixel at (x, y). */
    SetAlpha16(x: number, y: number, c: ColorAlpha16): void;

    /** Sets the RGBA64 pixel at (x, y). */
    SetRGBA64(x: number, y: number, c: ColorRGBA64): void;

    /** Returns a sub-image sharing pixels with the original. */
    SubImage(r: ImageRectangle): Image;
}

/** image.CMYK instance — in-memory image with At method returning color.CMYK values */
declare class ImageCMYK implements MutableImage {
    /** Returns the RGBA64 color of the pixel at (x, y). */
    At(x: number, y: number): Color;

    /** Returns the bounds of the image. */
    Bounds(): ImageRectangle;

    /** Returns the CMYK color of the pixel at (x, y). */
    CMYKAt(x: number, y: number): ColorCMYK;

    /** Returns the color model of the image. */
    ColorModel(): ColorModel;

    /** Reports whether the image is fully opaque. */
    Opaque(): boolean;

    /** Returns the index of the first element of Pix for the pixel at (x, y). */
    PixOffset(x: number, y: number): number;

    /** Returns the specific RGBA64 color of the pixel at (x, y). */
    RGBA64At(x: number, y: number): ColorRGBA64;

    /** Sets the pixel at (x, y) to the given color. */
    Set(x: number, y: number, c: Color): void;

    /** Sets the CMYK pixel at (x, y). */
    SetCMYK(x: number, y: number, c: ColorCMYK): void;

    /** Sets the RGBA64 pixel at (x, y). */
    SetRGBA64(x: number, y: number, c: ColorRGBA64): void;

    /** Returns a sub-image sharing pixels with the original. */
    SubImage(r: ImageRectangle): Image;
}

/** image.Gray instance — in-memory image with At method returning color.Gray values */
declare class ImageGray implements MutableImage {
    /** Returns the RGBA64 color of the pixel at (x, y). */
    At(x: number, y: number): Color;

    /** Returns the bounds of the image. */
    Bounds(): ImageRectangle;

    /** Returns the color model of the image. */
    ColorModel(): ColorModel;

    /** Returns the Gray color of the pixel at (x, y). */
    GrayAt(x: number, y: number): ColorGray;

    /** Reports whether the image is fully opaque. */
    Opaque(): boolean;

    /** Returns the index of the first element of Pix for the pixel at (x, y). */
    PixOffset(x: number, y: number): number;

    /** Returns the specific RGBA64 color of the pixel at (x, y). */
    RGBA64At(x: number, y: number): ColorRGBA64;

    /** Sets the pixel at (x, y) to the given color. */
    Set(x: number, y: number, c: Color): void;

    /** Sets the Gray pixel at (x, y). */
    SetGray(x: number, y: number, c: ColorGray): void;

    /** Sets the RGBA64 pixel at (x, y). */
    SetRGBA64(x: number, y: number, c: ColorRGBA64): void;

    /** Returns a sub-image sharing pixels with the original. */
    SubImage(r: ImageRectangle): Image;
}

// ype Gray16
// func NewGray16(r Rectangle) *Gray16
// func (p *Gray16) At(x, y int) color.Color
// func (p *Gray16) Bounds() Rectangle
// func (p *Gray16) ColorModel() color.Model
// func (p *Gray16) Gray16At(x, y int) color.Gray16
// func (p *Gray16) Opaque() bool
// func (p *Gray16) PixOffset(x, y int) int
// func (p *Gray16) RGBA64At(x, y int) color.RGBA64
// func (p *Gray16) Set(x, y int, c color.Color)
// func (p *Gray16) SetGray16(x, y int, c color.Gray16)
// func (p *Gray16) SetRGBA64(x, y int, c color.RGBA64)
// func (p *Gray16) SubImage(r Rectangle) Image

/** image.Gray16 instance — in-memory image with At method returning color.Gray16 values */
declare class ImageGray16 implements MutableImage {
    /** Returns the RGBA64 color of the pixel at (x, y). */
    At(x: number, y: number): Color;

    /** Returns the bounds of the image. */
    Bounds(): ImageRectangle;

    /** Returns the color model of the image. */
    ColorModel(): ColorModel;

    /** Returns the Gray16 color of the pixel at (x, y). */
    Gray16At(x: number, y: number): ColorGray16;

    /** Reports whether the image is fully opaque. */
    Opaque(): boolean;

    /** Returns the index of the first element of Pix for the pixel at (x, y). */
    PixOffset(x: number, y: number): number;

    /** Returns the specific RGBA64 color of the pixel at (x, y). */
    RGBA64At(x: number, y: number): ColorRGBA64;

    /** Sets the pixel at (x, y) to the given color. */
    Set(x: number, y: number, c: Color): void;

    /** Sets the Gray16 pixel at (x, y). */
    SetGray16(x: number, y: number, c: ColorGray16): void;

    /** Sets the RGBA64 pixel at (x, y). */
    SetRGBA64(x: number, y: number, c: ColorRGBA64): void;

    /** Returns a sub-image sharing pixels with the original. */
    SubImage(r: ImageRectangle): Image;
}

/** image.YCbCr instance — in-memory image with At method returning color.YCbCr values */
declare class ImageYCbCr implements Image {
    /** Returns the RGBA64 color of the pixel at (x, y). */
    At(x: number, y: number): Color;

    /** Returns the bounds of the image. */
    Bounds(): ImageRectangle;

    /** Returns the color model of the image. */
    COffset(x: number, y: number): number;

    /** Returns the color model of the image. */
    ColorModel(): ColorModel;

    /** Reports whether the image is fully opaque. */
    Opaque(): boolean;

    /** Returns the specific RGBA64 color of the pixel at (x, y). */
    RGBA64At(x: number, y: number): ColorRGBA64;

    /** Returns a sub-image sharing pixels with the original. */
    SubImage(r: ImageRectangle): Image;

    /* Returns the YCbCr color of the pixel at (x, y). */
    YCbCrAt(x: number, y: number): ColorYCbCr;

    /** Returns the index into the Y slice for the pixel at (x, y). */
    YOffset(x: number, y: number): number;
}

/** image.NYCbCrA instance — in-memory image with At method returning color.NYCbCrA values */
declare class ImageNYCbCrA implements Image {
    /** Returns the bounds of the image. */
    Bounds(): ImageRectangle;

    /** Returns the index of the first element of A that corresponds to the pixel at (x, y). */
    AOffset(x: number, y: number): number;

    /** Returns the RGBA64 color of the pixel at (x, y). */
    At(x: number, y: number): Color;

    /** Returns the color model of the image. */
    ColorModel(): ColorModel;

    /** Returns the specific NYCbCrA color of the pixel at (x, y). */
    NYCbCrAAt(x: number, y: number): ColorNYCbCrA;

    /** Reports whether the image is fully opaque. */
    Opaque(): boolean;

    /** Returns the specific RGBA64 color of the pixel at (x, y). */
    RGBA64At(x: number, y: number): ColorRGBA64;

    /** Returns a sub-image sharing pixels with the original. */
    SubImage(r: ImageRectangle): Image;
}

/** image.Paletted instance — in-memory image with palette-indexed pixels */
declare class ImagePaletted implements MutableImage {
    /** Returns the RGBA64 color of the pixel at (x, y). */
    At(x: number, y: number): Color;

    /** Returns the bounds of the image. */
    Bounds(): ImageRectangle;

    /** Returns the color index of the pixel at (x, y). */
    ColorIndexAt(x: number, y: number): number;

    /** Returns the color model of the image. */
    ColorModel(): ColorModel;

    /** Reports whether the image is fully opaque. */
    Opaque(): boolean;

    /** Returns the index of the first element of Pix for the pixel at (x, y). */
    PixOffset(x: number, y: number): number;

    /** Returns the specific RGBA64 color of the pixel at (x, y). */
    RGBA64At(x: number, y: number): ColorRGBA64;

    /** Sets the pixel at (x, y) to the given color. */
    Set(x: number, y: number, c: Color): void;

    /** Sets the color index of the pixel at (x, y). */
    SetColorIndex(x: number, y: number, index: number): void;

    /** Sets the RGBA64 pixel at (x, y). */
    SetRGBA64(x: number, y: number, c: ColorRGBA64): void;

    /** Returns a sub-image sharing pixels with the original. */
    SubImage(r: ImageRectangle): Image;
}

/** image.Uniform instance — theoretically infinite-sized image of uniform color */
declare class ImageUniform implements Image {
    /** Returns the RGBA64 color of the pixel at (x, y). */
    At(x: number, y: number): Color;

    /** Returns the bounds of the image. */
    Bounds(): ImageRectangle;

    /** Returns the color model of the image. */
    ColorModel(): ColorModel;

    /* Converts the given color to the image's color model. */
    Convert(c: Color): Color;

    /** Reports whether the image is fully opaque. */
    Opaque(): boolean;

    /** Returns the color's RGBA values as [r, g, b, a]. */
    RGBA(): [number, number, number, number];

    /** Returns the specific RGBA64 color of the pixel at (x, y). */
    RGBA64At(x: number, y: number): ColorRGBA64;
}

/** ColorPackage functions and constants (image/color) */
declare class ColorPackage {
    /** Creates a new RGBA color with 8 bits per channel (alpha-premultiplied). */
    NewRGBA(r: number, g: number, b: number, a: number): ColorRGBA;

    /** Creates a new RGBA64 color with 16 bits per channel (alpha-premultiplied). */
    NewRGBA64(r: number, g: number, b: number, a: number): ColorRGBA64;

    /** Creates a new NRGBA color with 8 bits per channel (non-alpha-premultiplied). */
    NewNRGBA(r: number, g: number, b: number, a: number): ColorNRGBA;

    /** Creates a new NRGBA64 color with 16 bits per channel (non-alpha-premultiplied). */
    NewNRGBA64(r: number, g: number, b: number, a: number): ColorNRGBA64;

    /** Creates a new Alpha color with 8-bit alpha channel. */
    NewAlpha(a: number): ColorAlpha;

    /** Creates a new Alpha16 color with 16-bit alpha channel. */
    NewAlpha16(a: number): ColorAlpha16;

    /** Creates a new Gray color with 8-bit luminance. */
    NewGray(y: number): ColorGray;

    /** Creates a new Gray16 color with 16-bit luminance. */
    NewGray16(y: number): ColorGray16;

    /** Creates a new CMYK color with 8 bits per channel. */
    NewCMYK(c: number, m: number, y: number, k: number): ColorCMYK;

    /** Creates a new YCbCr color. */
    NewYCbCr(y: number, cb: number, cr: number): ColorYCbCr;

    /** Creates a new NYCbCrA color (non-alpha-premultiplied Y'CbCr with alpha). */
    NewNYCbCrA(y: number, cb: number, cr: number, a: number): ColorNYCbCrA;

    /** Creates a palette, for NewPaletted or to find the closest color. */
    NewPalette(colors: Color[]): ColorPalette;

    /** Creates a color model that converts with a function. */
    ModelFunc(f: (c: Color) => Color): ColorModel;

    // ── Conversion functions ───────────────────────────────────────────────────

    /** Converts an RGB triple to a CMYK quadruple. Returns [c, m, y, k]. */
    RGBToCMYK(r: number, g: number, b: number): number[];

    /** Converts a CMYK quadruple to an RGB triple. Returns [r, g, b]. */
    CMYKToRGB(c: number, m: number, y: number, k: number): number[];

    /** Converts an RGB triple to a Y'CbCr triple. Returns [y, cb, cr]. */
    RGBToYCbCr(r: number, g: number, b: number): number[];

    /** Converts a Y'CbCr triple to an RGB triple. Returns [r, g, b]. */
    YCbCrToRGB(y: number, cb: number, cr: number): number[];

    // ── Standard color constants ───────────────────────────────────────────────

    /** Opaque black. */
    readonly Black: ColorGray16;

    /** Opaque white. */
    readonly White: ColorGray16;

    /** Fully transparent color. */
    readonly Transparent: ColorAlpha16;

    /** Fully opaque color. */
    readonly Opaque: ColorAlpha16;
}

/** ColorRGBA instance — traditional 32-bit alpha-premultiplied color, 8 bits per channel */
declare class ColorRGBA implements Color {
    /** Red channel [0, 255]. */
    readonly R: number;

    /** Green channel [0, 255]. */
    readonly G: number;

    /** Blue channel [0, 255]. */
    readonly B: number;

    /** Alpha channel [0, 255]. */
    readonly A: number;

    /** Returns alpha-premultiplied r, g, b, a values in range [0, 65535]. */
    RGBA(): number[];
}

/** ColorRGBA64 instance — 64-bit alpha-premultiplied color, 16 bits per channel */
declare class ColorRGBA64 implements Color {
    /** Red channel [0, 65535]. */
    readonly R: number;

    /** Green channel [0, 65535]. */
    readonly G: number;

    /** Blue channel [0, 65535]. */
    readonly B: number;

    /** Alpha channel [0, 65535]. */
    readonly A: number;

    /** Returns alpha-premultiplied r, g, b, a values in range [0, 65535]. */
    RGBA(): number[];
}

/** ColorNRGBA instance — non-alpha-premultiplied 32-bit color, 8 bits per channel */
declare class ColorNRGBA implements Color {
    /** Red channel [0, 255]. */
    readonly R: number;

    /** Green channel [0, 255]. */
    readonly G: number;

    /** Blue channel [0, 255]. */
    readonly B: number;

    /** Alpha channel [0, 255]. */
    readonly A: number;

    /** Returns alpha-premultiplied r, g, b, a values in range [0, 65535]. */
    RGBA(): number[];
}

/** ColorNRGBA64 instance — non-alpha-premultiplied 64-bit color, 16 bits per channel */
declare class ColorNRGBA64 implements Color {
    /** Red channel [0, 65535]. */
    readonly R: number;

    /** Green channel [0, 65535]. */
    readonly G: number;

    /** Blue channel [0, 65535]. */
    readonly B: number;

    /** Alpha channel [0, 65535]. */
    readonly A: number;

    /** Returns alpha-premultiplied r, g, b, a values in range [0, 65535]. */
    RGBA(): number[];
}

/** ColorAlpha instance — 8-bit alpha color */
declare class ColorAlpha implements Color {
    /** Alpha channel [0, 255]. */
    readonly A: number;

    /** Returns alpha-premultiplied r, g, b, a values in range [0, 65535]. */
    RGBA(): number[];
}

/** ColorAlpha16 instance — 16-bit alpha color */
declare class ColorAlpha16 implements Color {
    /** Alpha channel [0, 65535]. */
    readonly A: number;

    /** Returns alpha-premultiplied r, g, b, a values in range [0, 65535]. */
    RGBA(): number[];
}

/** ColorGray instance — 8-bit grayscale color */
interface ColorGray {
    /** Luminance [0, 255]. */
    readonly Y: number;

    /** Returns alpha-premultiplied r, g, b, a values in range [0, 65535]. */
    RGBA(): number[];
}

/** ColorGray16 instance — 16-bit grayscale color */
declare class ColorGray16 implements Color {
    /** Luminance [0, 65535]. */
    readonly Y: number;

    /** Returns alpha-premultiplied r, g, b, a values in range [0, 65535]. */
    RGBA(): number[];
}

/** ColorCMYK instance — fully opaque CMYK color, 8 bits per channel */
declare class ColorCMYK implements Color {
    /** Cyan channel [0, 255]. */
    readonly C: number;

    /** Magenta channel [0, 255]. */
    readonly M: number;

    /** Yellow channel [0, 255]. */
    readonly Y: number;

    /** Black channel [0, 255]. */
    readonly K: number;

    /** Returns alpha-premultiplied r, g, b, a values in range [0, 65535]. */
    RGBA(): number[];
}

/** ColorYCbCr instance — Y'CbCr color, 8 bits per channel. Used by JPEG, VP8, MPEG. */
declare class ColorYCbCr implements Color {
    /** Luma component [0, 255]. */
    readonly Y: number;

    /** Blue-difference chroma component [0, 255]. */
    readonly Cb: number;

    /** Red-difference chroma component [0, 255]. */
    readonly Cr: number;

    /** Returns alpha-premultiplied r, g, b, a values in range [0, 65535]. */
    RGBA(): number[];
}

/** color.NYCbCrA instance — non-alpha-premultiplied Y'CbCr with alpha, 8 bits per channel */
declare class ColorNYCbCrA implements Color {
    /** Luma component [0, 255]. */
    readonly Y: number;

    /** Blue-difference chroma component [0, 255]. */
    readonly Cb: number;

    /** Red-difference chroma component [0, 255]. */
    readonly Cr: number;

    /** Alpha channel [0, 255]. */
    readonly A: number;

    /** Returns alpha-premultiplied r, g, b, a values in range [0, 65535]. */
    RGBA(): number[];
}

/** color.Palette instance — a palette of colors */
declare class ColorPalette {
    /** Returns the palette color closest to c in Euclidean R,G,B space. */
    Convert(c: Color): Color;

    /** Returns the index of the palette color closest to c in Euclidean R,G,B,A space. */
    Index(c: Color): number;
}

/** Finite elements. The models and results are described in fem/FORMAT.md of fem_go_lib (github.com/osi4iot/fem_go_lib) */
interface Fem {
    /** Analyses a model (static, modal, harmonic, transient, thermal transient or thermomechanical). Throws an error with its mistakes in "errors" */
    Solve(model: FemModel, options?: FemSolveOptions): FemResult;

    /** Analyses a model and writes its files for the 3D viewer */
    ToViewer(model: FemModel, options?: FemViewerOptions): FemViewerExport;

    /** Saves what ToViewer (or SectionStresses) returns as a FEM model of a slide of this digital twin, over its scene ("fem" unless options.fem names another): only in the slides whose 3D Model panel allows it, up to 10 times in a row and then once a minute. The viewers that show the slide load it by themselves */
    SaveToSlide(viewerExport: FemViewerExport | FemSectionExport | FemReducedExport, options: FemSlideOptions): FemSlideSave;

    /** Removes a FEM model, with its results, from a slide of this digital twin, with the permission of SaveToSlide: {removed: false} when the slide has none of that name. The viewers that show the slide take it away by themselves */
    RemoveFromSlide(options: { slide: string; fem: string }): { removed: boolean };

    /** Analyses a static model and draws the stresses inside some cross sections of its frames and trusses (whose section has a shape): normal (Navier), shear (Jourawski and Saint-Venant torsion) and Von Mises. Save it with SaveToSlide as a FEM model of its own: it goes over that of ToViewer without placing it */
    SectionStresses(model: FemModel, sections: FemSectionRequest | FemSectionRequest[], options?: FemSectionOptions): FemSectionExport;

    /** Analyses a model and returns what shows it in the 3D viewer, live, in the place of the saved one: the femModelUpdate of a dtm2sim message. Its options must be those of the ToViewer that was saved */
    ViewerUpdate(model: FemModel, options?: FemViewerOptions): any;

    /** Analyses a model, which may be nonlinear, for several values of its parameters, on the same mesh, and writes for the 3D viewer the few fields (POD) that give all those results and the ones between. Save it once with SaveToSlide; then each message only needs the coefficients of ReducedCoefficients */
    ReducedModel(cases: FemReducedInput[], options?: FemReducedOptions): FemReducedExport;

    /** The femResultsModalValues of a dtm2sim message for some parameters of a reduced model, within those of its cases: {pod_1: 0.8, pod_2: -0.1} */
    ReducedCoefficients(rom: FemReducedModel, parameters: Record<string, number>): Record<string, number>;

    /** The points of the families of a study, each once, with the value of every parameter: those of ParametricModel */
    Points(study: FemStudy): Record<string, number>[];

    /** Analyses a model, which may be nonlinear, at each point of some variables (fem.Points), on the same mesh, and writes each result whole for the 3D viewer. Save it once with SaveToSlide; then each message only needs the values, femResultsParameters: {p_int: 310, w_front: 140}, and the viewer interpolates between the points calculated */
    ParametricModel(study: FemStudy, points: FemParametricInput[], options?: FemViewerOptions): FemParametricExport;

    /** Turns the modal coordinates of an instant into the femResultsModalValues of a dtm2pdb message: [mesh][field][mode] */
    ViewerCoordinates(q: number[], layout: FemViewerLayout): number[][][];

    /** Turns a model of sopy_fem (an object or its JSON text) into one of Solve, which also takes it as it is */
    FromSopy(model: any): FemModel;

    /** Idealises the solids of a 3D scene as a structure: slender ones as FRAME3D bars, thin ones as SHELL3D plates, the others as rigid blocks, joined where they touch. The scene of a slide of this digital twin ({slide}) or a glb (base64 text, ArrayBuffer or Uint8Array). The model has no supports, loads or analysis: add them and Solve it */
    FromScene(scene: { slide: string } | string | ArrayBuffer | Uint8Array, options?: FemSceneOptions): FemSceneResult;

    /** Lists the mistakes of a model without solving it: an empty list when it is right */
    Validate(model: FemModel): FemFieldError[];

    /** The size of a model without solving it, as this pipeline's go.fem would factorise it (the skyline; MUMPS only in fem_runner, for operations of 1e8 or more, or with analysis.solver "mumps") */
    Estimate(model: FemModel): FemEstimate;

    /** Mesh of a straight line of n elements (FRAME2D by default), with the sets "start" and "end" */
    Beam(options: FemBeamOptions): FemMesh;

    /** Mesh of a building frame, with the node sets base, top, level1… and the element sets columns, beams, beamsX, beamsY, columns1, beams1… */
    Frame(options: FemFrameOptions): FemMesh;

    /** In what a model is not the structure expected: empty when it is */
    Check(model: FemModel, expected: FemExpected): FemFieldError[];

    /** Mesh of a truss, or a frame, from its nodes and bars */
    Truss(options: FemTrussOptions): FemMesh;

    /** Mesh of a rectangle (QU04 by default), with the sets left, right, bottom, top, bl, br, tl and tr */
    Rect(options: FemRectOptions): FemMesh;

    /** Block of the 3D continuum: HEXA8 by default, or WEDGE6 (2 per cell), PYRA5 or TETRA4 / TETRA10 (6 per cell), with the sets left, right (x), front, back (y), bottom and top (z) */
    Brick(options: FemBrickOptions): FemMesh;

    /** Box of shells (SHELL3D): its faces share the nodes of their edges, their normals point out, and an opening may be centred in the top. Sets (nodes and elements) bottom, top, front, back, left, right and walls */
    Box(options: FemBoxOptions): FemMesh;

    /** Response of one degree of freedom, exact for loads that are linear in each step */
    SdofDuhamel(options: FemSdofOptions): FemSdofResponse;

    /** Response of one degree of freedom with Newmark (gamma 1/2 and beta 1/4 by default) */
    SdofNewmark(options: FemSdofOptions): FemSdofResponse;

    /** Dynamic amplification factor D, and phase lag in degrees, of a harmonic load at beta = Ω/ω */
    Amplification(beta: number, xi: number): FemAmplification;
}

interface FemEstimate {
    /** Free degrees of freedom */
    equations: number;
    /** Values of the matrix kept in skyline form, after the nodes are numbered again */
    profile: number;
    /** Values kept of each matrix: the profile, or fewer when it is kept sparse for MUMPS */
    entries: number;
    /** "skyline" or "MUMPS" */
    solver: string;
    /** Memory of the matrices kept at once */
    memoryMB: number;
    /** The limit it is compared with */
    limitMB: number;
    /** Multiplications of one factorisation by the skyline */
    operations: number;
}

interface FemFieldError {
    /** Field with the mistake, as "loads[1].nodes" */
    path: string;
    message: string;
}

interface FemMesh {
    elemType: string;
    nodes: number[][];
    elements: number[][];
    /** Named node selections */
    sets: any;
    /** Named element selections (fem.Box: bottom, top, walls…) */
    elementSets?: any;
}

interface FemModel {
    /** "structural", "thermal", "electrical" or "thermomechanical" */
    problem: string;
    /** BAR02, BAR03, TRUSS2D, TRUSS3D, FRAME2D, FRAME3D, SHELL3D, TETRA4, TETRA10, HEXA8, WEDGE6, PYRA5, TR03, TR06, QU04, QU08 or QU09 (not with mesh) */
    elemType?: string;
    /** "planeStress" (default), "planeStrain" or "axisymmetric" (a body of revolution: x the radius, y the axis) */
    planeType?: string;
    /** Instead of elemType, nodes and elements: {beam: {…}}, {frame: {…}}, {rect: {…}} or {truss: {…}}, with the options of fem.Beam, fem.Frame, fem.Rect or fem.Truss */
    mesh?: FemMeshGenerator;
    /** Coordinates: [x, y] or [x, y, z] (not with mesh) */
    nodes?: number[][];
    /** Node indices of each element, from 0 (not with mesh) */
    elements?: number[][];
    /** {name: {E, nu, G, rho, alpha, k, c, sigma, fy}}; orthotropic (shells): E2 (E is E1, nu ν12, G G12), G13, G23, alpha2, strengths Xt, Xc, Yt, Yc, S12 (Tsai–Wu), yield strengths fy, fy2, fs12 (Hill); E, nu, alpha, fy, k and c may be tables by temperature, [[T, value], …]; rubber membranes: model "neo-Hookean" with E; or {name: "steel"} for the usual values, in SI units (steel, aluminium, C25…) */
    materials: any;
    /** {name: {A, Iz, Iy, J, hy, hz, P, t, Zy, Zz, Avy, Avz (shear areas: Timoshenko), shape}}; shape: {rect: [b, h]}, {circle: d}, {tube: [d, t]} or {profile: "IPE 200"} (the catalogue of steel profiles: IPE, IPN, HEA, HEB, HEM, UPN, UPE, L, CHS, SHS, RHS, UB, UC…); shells: angle (of an orthotropic material from the local x), layers [{material, t, angle}] from the bottom */
    sections?: any;
    /** [{elements, elemType, material, section, orientation, offset, offsetAxes, releases, plasticHinges, plasticity, only, divisions}]; releases {start, end}: a list of rx, ry, rz freed (a hinge) or {rz: k} (semi-rigid, N·m/rad), about the bar's local axes; plasticHinges {at?: "ends" | fractions, Mp?: number | {y, z}, hardening?, capacity?} (without Mp, fy·Z); plasticity (2D and 3D continuum, shells: von Mises, Hill in orthotropic layers with fy, fy2, fs12 of the material): true or {fy?, hardening?, kinematic?}; only (trusses): "tension" or "compression" */
    properties?: any[];
    /** Named node selections */
    sets?: any;
    /** Named element selections */
    elementSets?: any;
    /** [{nodes, fix, angle, axes, unilateral}]: fix is fixed, pinned, rollerX…, a list of ux…rz, or {ux: value}; angle (degrees about z) or axes {x, y} hold the node along local axes (an inclined roller); unilateral "+" or "-": it only pushes that way, the node free to lift off */
    supports?: any[];
    /** Elastic supports: [{nodes, k: {ux…rz}, angle, axes, unilateral}] (springs, in global or local axes; unilateral "+"/"-": only pushing), [{elements, k, axes: "global" | "local"}] (a foundation) or the ground under a surface [{boundary | elements, k: {n, t}, unilateral, gap, curve: [[δ, p], …]}] (sides and faces of the continuum, or shells with unilateral "+"/"-") */
    springs?: any[];
    /** Contact between surfaces (static, or transient with geometry nonlinear): [{slave, master, search?, friction?, penalty?, method?}] or [{self, ...}], each surface {boundary?, elements?}; exact without friction, self or nonlinearity, else by a penalty (penalty·E/h, default 100); method: "penalty" forces it, "dual" takes friction and large sliding without a penalty (solids in 2D and 3D, also self, and shells, static or transient with geometry nonlinear; not the explicit method); wear: Archard's rate (m²/N); conductance: W/m²·K, a number or [[pressure, h], …], and gapConductivity: the heat through it (thermal and thermomechanical problems) */
    contacts?: {
        slave?: { boundary?: any; elements?: any };
        master?: { boundary?: any; elements?: any };
        self?: { boundary?: any; elements?: any };
        search?: number;
        friction?: number;
        penalty?: number;
        method?: "auto" | "penalty" | "dual";
        wear?: number;
        conductance?: number | [number, number][];
        gapConductivity?: number;
    }[];
    /** Line hinges of shells: [{nodes, k?, elements?}]: the shells of each side of the line turn freely about it (k: N·m/rad per metre) */
    lineHinges?: any[];
    /** Load cases for the rules of EN 1990: {name: {type: "permanent" | "variable", gamma?, gammaInf?, psi0?, psi1?, psi2?, group?}} (each load names its case with "case") */
    loadCases?: any;
    /** Load combinations: [{name, factors: {case: factor}}] or [{rule: "ULS" | "SLS" | "SLSfrequent" | "SLSquasiPermanent", name?}] */
    combinations?: any[];
    /** Thermal problem: [{nodes, T}] */
    temperatures?: any[];
    /** Electrical problem: [{nodes, V}] */
    voltages?: any[];
    /** Forces (also by their position: {point: [x, y], fy}), distributed loads, loads in the span, pressures, temperatures, gravity… */
    loads?: any[];
    /** Membrane analysis, the air: [{name, elements, p (Pa) or V (m³, inflated to a volume), closed, ground}] */
    chambers?: any[];
    /** [{nodes, m, J}], [{elements, mPerLength}] or [{elements, at, m}] */
    masses?: any[];
    /** Initial state of a transient: [{nodes, u, v}] */
    initial?: any[];
    /** Time functions: {name: {type: "table" | "harmonic" | "step" | "ramp", …}} */
    functions?: any;
    /** {type: "static" | "modal" | "buckling" | "spectrum" | "harmonic" | "transient" | "thermalTransient" | "thermomechanical" | "membrane", …}; with plastic hinges collapse: true (to the mechanism) or pushover: {node, dof, target}; shearDeformation: true (Timoshenko frames, thick shells); spectrum: {modes, spectrum: [[T, Sa], …] | {ec8: {ag, ground, type, importance, q, qVertical, beta}}, verticalSpectrum, directions: {x, y, z}, modalCombination: "CQC" | "SRSS", directionCombination: "SRSS" | "30%", damping}; transient with geometry "nonlinear" also takes method: "explicit" (central differences in stable substeps, for impacts, crushing and waves; all its elements; motion: the function the supports with a value follow); thermomechanical: T0, Tref, coupling: "oneWay" | "twoWay" (the structure heats: plasticHeat, absoluteZero), motion, geometry "nonlinear" */
    analysis?: any;
    /** {stations, every, history, fields, absoluteAcceleration} */
    output?: any;
}

interface FemMeshGenerator {
    beam?: FemBeamOptions;
    rect?: FemRectOptions;
    brick?: FemBrickOptions;
    box?: FemBoxOptions;
    truss?: FemTrussOptions;
    frame?: FemFrameOptions;
}

interface FemSolveOptions {
    /** The parts of the result the script reads, by their keys joined by dots: ["nodes.uz", "reactions", "elements.extremes"]. Only those come (with problem, analysis, the sizes, timeMs and warnings): faster than the whole result */
    results?: string[];
    /** Seconds: lowers the time limit of this call, to share the time of a script among several */
    timeLimit?: number;
}

interface FemResult {
    problem: string;
    analysis: string;
    elemType?: string;
    /** Degrees of freedom, and those not fixed (the equations) */
    dofs?: number;
    freeDofs?: number;
    /** The solver that solved it: skyline, MUMPS or iterative */
    solver?: string;
    /** The profile of the skyline, when it solved it */
    profile?: number;
    timeMs?: number;
    /** Maxima, balance of forces, table of modes or peaks of the histories */
    summary: any;
    warnings: string[];
    /** Values per node: ux, uy, uz, rx, ry, rz, T, V, sxx… */
    nodes: any;
    /** Reactions by component: {fx: {node: value}} */
    reactions: any;
    /** Supports in local axes: their reactions along the local axes held, {fx: {node: value}} */
    localReactions?: any;
    /** Frames with releases: at each released end {element, end: "start" | "end", node, rotation: {rz…} relative to its node (rad), moment?: {rz…} of the semi-rigid ones}; line hinges of shells: end "line", line (its index), rotation.rx about the line, moment.rx per metre; plastic hinges: end "inside" at the fraction at, moment, plastic {yielded, load?, order?, rotation?, ratio, beyondCapacity?} */
    hinges?: {
        element: number;
        end: "start" | "end" | "line" | "inside";
        node: number;
        rotation: Record<string, number>;
        moment?: Record<string, number>;
        line?: number;
        at?: number;
        plastic?: { yielded: boolean; load?: number; order?: number; rotation?: Record<string, number>; ratio: number; beyondCapacity?: boolean };
    }[];
    /** One-way trusses (only), supports and springs (unilateral): the solutions of the active set, the slack trusses, those that work, the supports lifted off (gap along the way they push), those that push, the springs that do not push */
    /** Response spectrum: each mode's period, spectral acceleration and base shear (N) along each direction excited; the base shear combined over the modes and the share of the mass of the modes */
    spectrum?: {
        modes: { mode: number; period: number; Sa: Record<string, number>; baseShear: Record<string, number> }[];
        baseShear: Record<string, number>;
        massRatio: Record<string, number>;
        modalCombination: string;
        directionCombination: string;
        damping: number;
        directions: Record<string, number>;
    };
    /** Contact: each pair's slave nodes in reach and out of it, those in contact and slipping, the greatest pressure, the force of the master on the slave and each node's pressure, gap, tangential traction and slip */
    contact?: {
        pairs: {
            path: string;
            nodes: number;
            outOfReach: number;
            active: number;
            slipping?: number;
            maxPressure: number;
            force: number[];
            /** With wear: the largest depth worn and the volume (per unit of thickness in 2D) */
            maxWear?: number;
            wornVolume?: number;
            points: { node: number; pressure: number; gap: number; shear?: number; slip?: boolean; wear?: number }[];
        }[];
    };
    /** Ground supports on surfaces (static): their points, those that push, the greatest pressure and the force on the structure */
    surfaceSupports?: { path: string; points: number; pressing: number; maxPressure: number; force: number[] }[];
    unilateral?: {
        iterations: number;
        slack: number[];
        working: number;
        lifted: { node: number; dof: string; gap: number }[];
        bearing: number;
        openSprings?: { node: number; dof: string; gap: number }[];
    };
    /** Static analysis with plastic hinges: the hinges and those that yielded, mechanism (the path ended on one: peakFactor is the collapse factor), the load factor and monitored displacement at the end, the sequence of yielding and the pushover */
    plastic?: {
        hinges: number;
        yielded: number;
        mechanism: boolean;
        peakFactor: number;
        loadFactor: number;
        value: number;
        sequence?: { order: number; element: number; end: string; node: number; at?: number; load: number; value: number }[];
        pushover?: { node: number; dof: string; target: number; reached: boolean; peakBaseShear: number };
        beyondCapacity?: number[];
        /** The continuum with plasticity: its points of integration, those that have yielded, those yielding at the end, the largest equivalent plastic strain (nodes.plasticStrain, gauss.plasticStrain) */
        points?: number;
        yieldedPoints?: number;
        yieldingPoints?: number;
        maxPlasticStrain?: number;
    };
    /** With load combinations: the combination of these fields */
    combination?: string;
    /** With load combinations: each one {name, expression, factors, rule?, max, reactions, criticalFactor?, converged?, warnings?} */
    combinations?: any[];
    /** Static analysis with load combinations: {nodes, reactions, elements, shells, gauss} each field {min, max, minBy, maxBy} (minBy: index in combinations), and governing {field: {value, node?, element?, combination}} */
    envelope?: any;
    /** Bars: x, N, Vy, Vz, T, My, Mz, ux, uy, uz at the stations, and extremes */
    elements: any;
    /** 2D continuum: stresses and strains at the Gauss points */
    gauss: any;
    /** Shells: Nx…Mxy, Qx, Qy, and the stresses of top, mid and bottom; plies[element][layer] {layer, bottom: [σ1, σ2, τ12], top, tsaiWu?} of orthotropic and layered shells */
    shells: any;
    /** Modes: f, omega, period, participation, effectiveMass, shape */
    modes: any[];
    /** Buckling: [{factor, shape}], the lowest factor first (also summary.criticalFactor) */
    buckling?: any[];
    /** Geometry nonlinear: the critical points of the path, [{load, value, kind: "limit" | "bifurcation", unstable, shape}] */
    critical?: any[];
    /** Harmonic analysis */
    frequencies: number[];
    /** Transient analysis: times of the histories */
    time: number[];
    /** Histories, or frequency responses, asked for in output.history */
    history: any[];
    /** Transient by modal superposition: [step][mode] */
    modalCoordinates: number[][];
    /** Full fields at the times asked for in output.fields */
    snapshots: any[];
    timeMs: number;
}

interface FemBeamOptions {
    /** Length */
    L: number;
    /** Number of elements (1 by default) */
    n?: number;
    elemType?: string;
    direction?: number[];
    origin?: number[];
}

interface FemFrameOptions {
    /** Spans of the bays along x: [5, 5] */
    x: number | number[];
    /** Spans of the bays along y; without it the frame is plane */
    y?: number | number[];
    /** Heights of the storeys (vertical: z, or y in a plane frame) */
    z: number | number[];
    elemType?: string;
    origin?: number[];
    /** A slab of SHELL3D on each storey (3D only), joined to the beams: true (0.25 m thick), a thickness, or {t, cell} (cells no larger than cell m; by default 1 m and at least 10 in each direction). Element sets slabs, slabs1…; section "slab" */
    slabs?: boolean | number | { t?: number; cell?: number };
}

interface FemExpected {
    /** Overall size along the axes */
    size?: number[];
    /** How many bars: columns, beams… */
    bars?: number;
    /** Total of the loads along the axes, in a static analysis */
    load?: number[];
    /** Where the concentrated loads are, from the lower left corner of the structure: [[2.5, 3]] */
    points?: number[][];
    /** The stretches of bars with distributed loads, from the same corner: [[[0, 3], [5, 3]]] */
    lines?: number[][][];
}

interface FemTrussOptions {
    nodes: number[][];
    /** Pairs of node indices, from 0 */
    bars: number[][];
    elemType?: string;
}

interface FemRectOptions {
    lx: number;
    ly: number;
    nx?: number;
    ny?: number;
    elemType?: string;
    origin?: number[];
}

interface FemBrickOptions {
    lx: number;
    ly: number;
    lz: number;
    nx?: number;
    ny?: number;
    nz?: number;
    elemType?: string;
    origin?: number[];
}

interface FemBoxOptions {
    lx: number;
    ly: number;
    lz: number;
    /** Size of the cells (by default an eighth of the smallest side) */
    cell?: number;
    nx?: number;
    ny?: number;
    nz?: number;
    /** The faces: bottom, top, front (y = 0), back, left (x = 0), right; all by default */
    faces?: string[];
    /** [width along x, width along y] of an opening centred in the top */
    opening?: number[];
    origin?: number[];
}

interface FemSdofOptions {
    m: number;
    k?: number;
    /** Damping ratio */
    xi?: number;
    dt: number;
    /** Force at each step (or ag) */
    f?: number[];
    /** Acceleration of the base at each step (or f) */
    ag?: number[];
    u0?: number;
    v0?: number;
    gamma?: number;
    beta?: number;
}

interface FemSdofResponse {
    t: number[];
    u: number[];
    v: number[];
    a: number[];
}

interface FemViewerOptions {
    /** Name of the meshes ("fem_mesh") */
    name?: string;
    /** Plane of a 2D model: "xz" (vertical, default), "xy" or "yz" */
    plane?: string;
    /** 2D continuum: draws it with its thickness */
    thickness?: boolean;
    /** Von Mises of the shells, on both faces: "mid" adds the middle. "top" (default) or "bottom", the one kept where only one is */
    surface?: string;
    /** Radius of the bars, instead of their section */
    radius?: number;
    /** Instant of a direct transient (the last by default) */
    time?: number;
    /** Harmonic analysis by modal superposition: shows its response at this frequency (Hz), not its first mode */
    frequency?: number;
    /** "mass" (default) or "max" */
    normalize?: string;
    /** Colour range of some fields, with the axes of the model (2D: Disp_Y is uy): {Disp_Y: [-0.1, 0.1]} */
    range?: any;
    /** Internal forces that can be shown, as diagrams: N, Vy, Vz, T, My, Mz (all those of the model by default) */
    diagrams?: string[];
    /** Size of a diagram, as a fraction of the longest bar (0.2) */
    diagramScale?: number;
    /** Length per unit of force: {Mz: 1e-4} */
    diagramScales?: any;
    /** "tension" (default) or "compression" */
    momentSide?: string;
    /** The loads, the supports and the reactions (forces and moments, of a static result), as four meshes (true by default) */
    symbols?: boolean;
    /** Membranes: draws the model with its images in its planes of symmetry: ["x", "y", "z"] (x = 0, y = 0, z = 0), or some of them */
    mirror?: string[];
    /** ViewerUpdate: false sends only the results, over the mesh of the model saved (the nodes must be the same) */
    geometry?: boolean;
    /** Frames that the viewer plays by itself, with a bar over the 3D model: a vibration mode (modal), a buckling mode, the response of a transient, a thermal transient, or the steps of a static path (geometry nonlinear, plasticity, pushover), with the load factor of each, or of the inflation of a membrane (increments) */
    animation?: boolean | FemAnimationOptions;
    /** Each load case of a linear static model is a state of the same file, which the viewer adds up with the factors of any combination (dtm2sim femResultsModalValues: {G: 1.35, Q: 1.5}). With dynamics, also the vibration modes and the response along the time */
    superposition?: boolean | FemSuperpositionOptions;
}

interface FemSuperpositionOptions {
    /** The same structure with other loads and masses, by a modal analysis, a transient by modal superposition or a response spectrum */
    dynamics?: FemSuperposedDynamics[];
    /** A load at several positions: a state for each, and a history whose axis is a variable, the position (dtm2sim femResultsParameters: {x_truck: 12.5}) */
    moving?: FemMovingLoad[];
    /** Besides those of the model: the factor of each load case, history and spectrum (one at most), {G: 1, Q: 0.3, quake: 1} */
    combinations?: { name: string; label?: string; factors: Record<string, number> }[];
    /** The least and the greatest value of each point over the combinations (all of them by default), with every instant kept of their histories and both ends of their spectra */
    envelope?: boolean | { name?: string; label?: string; combinations?: string[] };
    /** The combination, load case, history, spectrum or envelope shown at first (the first combination by default) */
    show?: string;
}

interface FemMovingLoad {
    /** Name of its history, the factor of the load in a combination: letters, digits, _ and - */
    name: string;
    label?: string;
    /** The variable that places the load, as femResultsParameters names it: "x_truck" */
    parameter: string;
    units?: string;
    /** Its value shown at first (the first of values by default) */
    default?: number;
    tolerance?: number;
    /** The values where the load is calculated, from the least to the greatest: the distance along path, [0, 2, 4, …] */
    values: number[];
    /** A load case of the model for each value, "" where nothing acts; or path and loads */
    cases?: string[];
    /** The points of the line that the load goes along, [[0, 0, 0], [40, 0, 0]] */
    path?: number[][];
    /** Point loads at value + offset along path: [{fz: -100000}, {offset: -4, fz: -100000}] for two axles. One off the line does not act */
    loads?: { offset?: number; fx?: number; fy?: number; fz?: number; mx?: number; my?: number; mz?: number }[];
}

interface FemSuperposedDynamics {
    /** Name of its history or of its spectrum: letters, digits, _ and - */
    name: string;
    label?: string;
    /** {type: "modal", modes} or {type: "transient", method: "modal", modes, dt, steps, damping, base} or {type: "spectrum", modes, spectrum, directions, modalCombination, directionCombination, damping} */
    analysis: any;
    /** Functions of time of its loads and of its base */
    functions?: any;
    /** Loads along the time, with function */
    loads?: any[];
    /** Masses besides those of the model (the part of the live load that moves) */
    masses?: any[];
    /** What the modes left out give statically, as a state more (true by default) */
    correction?: boolean;
    /** {every: 2}: one of every 2 steps */
    output?: any;
}

interface FemAnimationOptions {
    /** Number of frames: 48 per period of a mode; all the kept steps of a modal transient (up to 200); 40 of a direct or thermal transient or of a static path (at most 100, each the whole fields) */
    frames?: number;
    /** Seconds of a playback at speed 1 (2 for a mode, 8 otherwise) */
    duration?: number;
    /** Modal analysis: the mode that vibrates, from 1 (the first elastic one by default) */
    mode?: number;
    /** Starts again at the end (true by default) */
    loop?: boolean;
}

interface FemViewerLayout {
    meshes: number;
    fields: number;
    modeScales: number[];
}

interface FemViewerExport {
    /** Binary glTF, in base64 */
    glb: string;
    /** Contents of the FEM results file */
    results: any;
    layout: FemViewerLayout;
    result: FemResult;
    /** With options.superposition: the result of each of its dynamics, by name */
    dynamics?: Record<string, FemResult>;
}

interface FemReducedInput {
    /** The value of each parameter in this case, with the same names in all: {P: 1000, E: 2e9} */
    parameters: Record<string, number>;
    /** With the same nodes and elements in all the cases: the parameters are its loads, materials, sections, supports… */
    model: FemModel;
    /** By default, its parameters */
    label?: string;
}

/** Those of ToViewer, without superposition, animation, time, geometry or mirror */
interface FemReducedOptions extends FemViewerOptions {
    reduction?: {
        /** The error allowed in each case, against the largest one (0.001) */
        tolerance?: number;
        /** The most fields kept (30) */
        modes?: number;
        /** The case shown at first, "case_3" (the largest by default) */
        show?: string;
    };
}

/** What turns the parameters into coefficients: small, to keep in kvStore. Its cases are also the table to train a network with */
interface FemReducedModel {
    parameters: string[];
    /** The order of the coefficients: pod_1, pod_2… */
    states: string[];
    /** error: what the fields leave out of the case. leftOut: the error of interpolating it from the others */
    cases: { name: string; label?: string; parameters: Record<string, number>; coefficients: number[]; error: number; leftOut?: number }[];
    /** The largest error of the cases */
    error: number;
    /** The root mean square of leftOut: it tells whether there are enough cases */
    leaveOneOut?: number;
    /** The largest error of each result in the cases, against the largest value with its units */
    fields: Record<string, number>;
}

/** The variables of a parametric model and the families of their values */
interface FemStudy {
    /** Of the sequence of the results ("study" by default) */
    name?: string;
    label?: string;
    /** The variable that the animation bar goes along */
    play?: string;
    /** default: its value when a message does not give it (0). tolerance: the difference with a fixed value that does not count, the noise of a sensor */
    parameters: { name: string; label?: string; units?: string; default?: number; tolerance?: number }[];
    /** The variables that change together, the actions that may be concomitant: every crossing of grid (increasing values), or some points. The others keep their fixed value (their default). At most 6 variables in a family */
    families: {
        name: string;
        label?: string;
        grid?: Record<string, number[]>;
        points?: Record<string, number>[];
        fixed?: Record<string, number>;
        /** false: the nearest point is shown, not an interpolation (buckling, a contact that opens) */
        interpolate?: boolean;
        /** In which order the actions are applied: for who reads the results */
        order?: string[];
    }[];
}

interface FemParametricInput {
    /** A point of a family, once: those of fem.Points. The parameters not given take their default */
    parameters: Record<string, number>;
    /** With the same nodes and elements in all the points; static (linear or not) or a membrane */
    model: FemModel;
    label?: string;
}

interface FemParametricExport {
    /** Binary glTF, in base64 */
    glb: string;
    /** Contents of the FEM results file */
    results: any;
    layout: FemViewerLayout;
    /** Of each point: its step in the file, or why it was left out (it did not converge) */
    points: { parameters: Record<string, number>; label?: string; step?: number; problem?: string }[];
}

interface FemReducedExport {
    /** Binary glTF, in base64 */
    glb: string;
    /** Contents of the FEM results file */
    results: any;
    layout: FemViewerLayout;
    rom: FemReducedModel;
}

interface FemSlideOptions {
    /** Id of the slide, or "<slide>:<frame>" in a canvas: the Files tab of the 3D model settings says it */
    slide: string;
    /** Name of the FEM model of the slide ("fem" by default): letters, digits, _ and -, at most 40. A slide has up to 20, each with its results, placement and legend */
    fem?: string;
    /** What fem.ViewerUpdate returns of the same model and options: the viewers that show a model like it change without loading it */
    update?: any;
}

interface FemSectionRequest {
    /** Number of the bar (a frame or a truss), from 0; or point */
    element?: number;
    /** Instead of element and at: a point of the bar, with the coordinates of the nodes */
    point?: number[];
    /** Fraction of its length (0.5 by default); at a point load, the forces just before it */
    at?: number;
    /** Name of its mesh: <options.name>_<name> */
    name?: string;
}

interface FemSceneOptions {
    /** k: a solid k times longer than its section is a bar, k times wider than thick a plate (10) */
    slenderness?: number;
    /** Side of the cells of the plates, in m (a sixth of the shorter side of each plate) */
    shellSize?: number;
    /** Largest gap between two solids that are still joined, in m (a tenth of the thinner) */
    tolerance?: number;
    /** Mesh the blocks (neither bars nor plates) with TETRA4 tetrahedra instead of taking them as rigid blocks (false) */
    solids?: boolean;
    /** Side of the cubes of the solids, in m (a quarter of the smallest size of each one) */
    solidSize?: number;
    /** Role of some objects, by name (also the custom property fem_role of the object); surface: a shell on the skin of a
     * closed body (a tank drawn with its floor and its lid) */
    roles?: Record<string, "frame" | "shell" | "surface" | "rigid" | "solid" | "ignore">;
    /** Thickness in m of some shells, by name: that of a surface without thickness (in report.missing), or another one than drawn for a plate; on a curved shell it also sizes its mesh. Also of a part of a shell: "Tank.top", ".bottom", ".sides" (report.objects[].parts) */
    thicknesses?: Record<string, number>;
    /** Material of the model for a material or an object of the scene, by name: a name of the table (S275, HA-25, C24…) or its properties */
    materials?: Record<string, string | Record<string, number>>;
    /** Side of the triangles of some shells in m, by name: the largest one of the object (smaller near its joints and edges if they ask for less), or that of a part ("Tank.bottom"); of a solid, the side of its cubes */
    meshSizes?: Record<string, number>;
    /** Zones of the scene where the shells are meshed finer, growing away from them by a fifth of the distance: a sphere {at: [x, y, z], radius, size} or a box {x?, y?, z?: [from, to], size} (an axis left out: all of it), only on some objects with objects: ["Wall"] */
    refine?: { at?: number[]; radius?: number; x?: number[]; y?: number[]; z?: number[]; objects?: string[]; size: number }[];
}

interface FemSceneObject {
    name: string;
    /** frame, shell, rigid, solid or ignored */
    role: string;
    /** sizes of its box, from the largest */
    size: [number, number, number];
    /** where it is in the scene: the lowest and highest x, y and z of its box */
    box: [[number, number, number], [number, number, number]];
    /** the middle of its box */
    centre: [number, number, number];
    section?: any;
    material?: string;
    elements?: number;
    joined?: string[];
    note?: string;
}

interface FemSceneResult {
    /** sets: each object, <bar>.start, <bar>.end, base (the lowest nodes); elementSets: each object */
    model: FemModel;
    report: {
        objects: FemSceneObject[];
        joints: { a: string; b: string; kind: string; at: [number, number, number] }[];
        /** each material of the model and what it is ("" not known: give it before solving) */
        materials: Record<string, string>;
        /** materials and thicknesses still to give */
        missing?: string[];
        warnings?: string[];
        nodes: number;
        elements: number;
    };
}

interface FemSectionOptions {
    /** Name of the meshes ("section") */
    name?: string;
    /** Plane of a 2D model, as in ToViewer ("xz") */
    plane?: string;
    /** Points along the larger side, or rings of a circle (24, from 4 to 100) */
    divisions?: number;
    /** Turned onto the plane of the bar, in front of it (true in 2D models), or across it (false, the default in 3D) */
    flat?: boolean;
    /** Enlarges the sections about their point (1) */
    scale?: number;
    /** Moves them, in the axes of the nodes */
    offset?: number[];
    /** Colour range of some fields: {Normal_Stress: [-2e6, 2e6]} */
    range?: Record<string, [number, number]>;
}

interface FemSectionValues {
    name: string;
    element: number;
    at: number;
    /** Distance from the start of the bar */
    x: number;
    N: number;
    Vy: number;
    Vz: number;
    T: number;
    My: number;
    Mz: number;
    sigmaMin: number;
    sigmaMax: number;
    tauMax: number;
    vonMisesMax: number;
}

interface FemSectionExport {
    /** Binary glTF, in base64 */
    glb: string;
    /** Contents of the FEM results file: Normal_Stress, Shear_Stress, Shear_Stress_Y, Shear_Stress_Z and Von_Mises (Pa) */
    results: any;
    layout: FemViewerLayout;
    /** The forces and the extremes of the stresses of each section */
    sections: FemSectionValues[];
    /** Each section as a FEM model of its own, with its legend in 3D: what SaveToSlide saves as <fem>--<section> */
    parts: FemSectionPart[];
}

interface FemSectionPart {
    name: string;
    glb: string;
    results: any;
    layout: FemViewerLayout;
}

interface FemSlideSaveModel {
    /** The FEM model of the section: <fem>--<section> */
    fem: string;
    saved: boolean;
    reason?: string;
    version: string;
}

interface FemSlideSave {
    saved: boolean;
    /** Why it was not saved: "unchanged" or "too soon" */
    reason?: string;
    version?: string;
    /** The sections of SectionStresses, each one a FEM model: how each one went */
    models?: FemSlideSaveModel[];
    /** The FEM models of the sections of before, removed */
    removed?: string[];
}

interface FemAmplification {
    D: number;
    phase: number;
}

/** A regular grid of cells: origin is the centre of the south-west cell, cell (i, j) is i columns east and j rows north. Degrees in EPSG:4326, metres in UTM (EPSG:326zz, EPSG:327zz, EPSG:258zz) */
interface GeoGrid {
    crs: string;
    origin: [number, number];
    dx: number;
    dy: number;
    nx: number;
    ny: number;
    /** west, south, east, north of its outer edges, in longitude and latitude (given by geo.Grid and geo.Around) */
    bounds?: [number, number, number, number];
    /** its outer corners in longitude and latitude: north-west, north-east, south-east, south-west */
    corners?: [number, number][];
}

interface GeoAroundOptions {
    lon: number;
    lat: number;
    /** to each side of the point */
    radiusKm: number;
    nx: number;
    /** nx by default */
    ny?: number;
}

interface GeoVariable {
    /** letters, digits and _, starting with a letter */
    name: string;
    units?: string;
    /** "scalar" by default; a vector has two components, east and north (u, v) */
    kind?: "scalar" | "vector";
    components?: [string, string];
}

/** A geo set: fields on a grid at some times. values: by variable, for each time the value of each cell (row by row from the south; null: none); a vector {u: [...], v: [...]} */
interface GeoSet {
    /** letters, digits, _ and -, at most 40: the set of a slide with this name is replaced */
    name: string;
    /** where the data come from ("open-meteo:icon_d2", "sensors"…) */
    source?: string;
    /** when it was issued (ISO 8601) */
    issued?: string;
    /** shown on the map, as the licence of the data asks */
    attribution?: string;
    grid: GeoGrid;
    /** ISO 8601, going forward */
    times: string[];
    variables: GeoVariable[];
    values: Record<string, (number | null)[][] | Record<string, (number | null)[][]>>;
}

interface GeoLonLat {
    lon: number;
    lat: number;
}

interface GeoPointValue {
    lon: number;
    lat: number;
    value: number;
}

interface GeoSampleOptions {
    lon: number;
    lat: number;
    /** ISO 8601: the nearest time of the set (the first by default) */
    time?: string;
}

interface GeoVectorSample {
    u: number | null;
    v: number | null;
    speed: number | null;
    /** where it comes from, in degrees from the north (as the wind is given) */
    direction: number | null;
    [component: string]: number | null;
}

interface GeoSample {
    time: string;
    values: Record<string, number | null | GeoVectorSample>;
}

interface GeoInterpolateOptions {
    grid: GeoGrid;
    /** 2 by default */
    power?: number;
    /** the points farther than this are left out; a cell without any has none (null) */
    radiusKm?: number;
}

interface GeoContourFeature {
    type: "Feature";
    properties: { level: number };
    geometry: { type: "MultiLineString"; coordinates: [number, number][][] };
}

interface GeoContours {
    type: "FeatureCollection";
    features: GeoContourFeature[];
}

interface GeoUTMPoint {
    x: number;
    y: number;
    zone: number;
    south: boolean;
    /** EPSG:326zz or EPSG:327zz */
    crs: string;
}

interface GeoSlideOptions {
    /** the id of the slide whose Map panels show it */
    slide: string;
}

interface GeoSlideSave {
    saved: boolean;
    version: string;
    /** why it was not saved: "unchanged" (that version is there) or "too soon" (about a save a minute, in bursts of 10) */
    reason?: string;
}

interface GeoRemoveOptions {
    slide: string;
    name: string;
}

interface GeoReadOptions {
    /** the id of the slide that has the set */
    slide: string;
    /** its name: that of the Weather node's forecast, of the flood or wind of a FEM Runner node, of a SaveToSlide */
    set: string;
    /** the point; by default the digital twin's asset */
    lon?: number;
    lat?: number;
    /** some variables; by default all */
    variables?: string[];
    /** ISO 8601: the nearest time of the set */
    time?: string;
    /** ISO 8601: the times from… to… (by default all) */
    from?: string;
    to?: string;
}

interface GeoVectorSeries {
    u: (number | null)[];
    v: (number | null)[];
    speed: (number | null)[];
    /** where it comes from, in degrees from the north (as the wind is given) */
    direction: (number | null)[];
    [component: string]: (number | null)[];
}

interface GeoPointSeries {
    slide: string;
    set: string;
    source: string;
    issued: string;
    lon: number;
    lat: number;
    /** ISO 8601 */
    times: string[];
    /** each variable over the times; null where it has no value */
    values: Record<string, (number | null)[] | GeoVectorSeries>;
}

interface GeoWindPressureOptions {
    /** m/s at the height from (a forecast gives it at 10 m) */
    speed: number;
    /** m above the ground where the pressure is wanted (10 by default) */
    height?: number;
    /** m above the ground of the speed (10 by default) */
    from?: number;
    /** roughness length of the terrain, m: 0.01 open sea, 0.05 open land (default), 0.3 a town, 1 a city centre */
    z0?: number;
    /** density of the air, kg/m³ (1.25 by default) */
    rho?: number;
    /** factor of the gust over the mean speed (1 by default; 1.5 to 1.8 for a peak) */
    gust?: number;
}

/** Geo sets for the Map panels (fields on a grid at some times) and what to do with points and grids */
interface Geo {
    /** Checks a grid and gives it with its bounds and corners in longitude and latitude */
    Grid(grid: GeoGrid): GeoGrid;
    /** A grid in longitude and latitude centred on a point, its cells about square on the ground */
    Around(options: GeoAroundOptions): GeoGrid;
    /** The centres of the cells, row by row from the south */
    Cells(grid: GeoGrid): GeoLonLat[];
    /** The value of each variable at a point and time, bilinear between the cells; null outside the grid */
    Sample(set: GeoSet, options: GeoSampleOptions): GeoSample | null;
    /** The value of each cell from those of some points (IDW): sensors or stations as a field */
    Interpolate(points: GeoPointValue[], options: GeoInterpolateOptions): (number | null)[];
    /** The isolines of a field at some levels, as GeoJSON */
    Contours(grid: GeoGrid, values: (number | null)[], levels: number[]): GeoContours;
    /** A point in its UTM zone */
    ToUTM(lon: number, lat: number): GeoUTMPoint;
    /** A point of a UTM zone in longitude and latitude */
    FromUTM(x: number, y: number, crs: string): GeoLonLat;
    /** Saves a geo set in a slide of this digital twin, where its Map panels show it (a field or vectors layer); it replaces the set of the same name */
    SaveToSlide(set: GeoSet, options: GeoSlideOptions): GeoSlideSave;
    /** Removes a geo set from a slide */
    RemoveFromSlide(options: GeoRemoveOptions): { removed: boolean };
    /** Reads a geo set saved in a slide of this digital twin (a forecast, a flood, a wind over the terrain) at a point, by default the digital twin's asset: its values over the times; null outside the set. For the loads of a FEM model */
    ReadFromSlide(options: GeoReadOptions): GeoPointSeries | null;
    /** The pressure of a wind, q = ½·ρ·v² (Pa), at a height from its speed at another, by the logarithmic profile: q times a pressure coefficient is the p of a FEM load on a face */
    WindPressure(options: GeoWindPressureOptions): { speed: number; q: number };
    /** The loads on a FEM model of a wind around the buildings calculated by OpenFOAM (a FEM Runner node of type cfd_wind that named the buildings of its pressures): its shells, membranes and free faces of solids near their walls and roofs take q · (Cp − internal), q = ½·ρ·(gust·speed)²; add `loads` to those of the model */
    CfdPressureLoads(model: object, options: GeoCfdLoadOptions): GeoCfdLoadResult;
}

interface GeoCfdLoadOptions {
    /** m/s at 10 m above the ground */
    speed: number;
    /** degrees from the north it comes from */
    direction: number;
    /** factor of the gust over the speed (1 by default) */
    gust?: number;
    /** Cp inside the building, on the side of the shells towards it (0 by default; +0.2 or -0.3 by the codes) */
    internal?: number;
    /** density of the air, kg/m³ (1.25 by default) */
    rho?: number;
    /** with the transient method (les): the largest pressure towards the inside, or suction, of each face instead of the mean,
     * without gust; not at once in all the faces: for the skin and its fixings */
    peak?: "pressure" | "suction";
    /** where the (0, 0, 0) of the model is (metres, z up), and where its y axis looks (degrees from the north); scene: the
     * slide whose 3D scene the model is in (as fem.FromScene gives it), placed where that scene is in the wind, so that its
     * objects keep their heights */
    origin: { lon: number; lat: number; bearing?: number; z?: number; scene?: string };
    /** the elements loaded: a set, a selector or a list (all by default) */
    elements?: unknown;
    /** the cases (16 hexadecimal characters of cfd_cache/); the newest with the pressures of this wind by default */
    key?: string;
}

interface GeoCfdLoadResult {
    key: string;
    buildings: string[];
    /** of the cases: steady, or les (transient) */
    method: "steady" | "les";
    /** s, of the transient cases: how long their average, and so their peaks, is with this wind */
    averageTime?: number;
    /** FEM loads: {elements: [k], p} on shells and membranes, {boundary: nodes, p} on faces of solids */
    loads: object[];
    faces: number;
    loaded: number;
    /** Pa */
    q: number;
    maxPressure: number;
    minPressure: number;
    /** N, the force of the loads in the axes of the model */
    force: [number, number, number];
    warnings: string[];
}

/** Destructuring result of go.All() */
interface GoAllResult {
    color: ColorPackage;
    image: ImagePackage;
    http: Http;
    kvStore: KvStore;
    tabStore: TabStore;
    log: Logger;
    time: TimePackage;
    utils: Utils;
    yolo: Yolo;
    dsp: DSP;
    fem: Fem;
    geo: Geo;
}

/** Root Go() instance */
interface GoRoot {
    /** Returns all package instances for destructuring */
    All(): GoAllResult;

    /** Instance to give access to color package */
    Color(): ColorPackage;

    /** Instance to give access to image package */
    Image(): ImagePackage;

    /** Instance to give access to http package */
    Http(): Http;

    /** Instance to give access to kvstore package */
    KvStore(): KvStore;

    /** Instance to give access to the tabStore package: the memory of this tab */
    TabStore(): TabStore;

    /** Instance to give access to log package */
    Logger(): Logger;

    /** Instance to give access to time package */
    Time(): TimePackage;

    /** Instance to give access to utils package */
    Utils(): Utils;

    /** Instance to give access to yolo package */
    Yolo(): Yolo;

    /** Instance to give access to DSP package */
    Dsp(): DSP;

    /** Instance to give access to the finite element package */
    Fem(): Fem;

    /** Instance to give access to the geo package: the fields of the Map panels */
    Geo(): Geo;
}

/** Creates the root Go instance */
declare function Go(): GoRoot;

// ─── Entry point function signatures ─────────────────────────────────────────
// Declaring these globally lets the TS Language Service type the `msg`
// parameter automatically when the user writes function process(msg) { ... }

declare function process(msg: Message): any;
declare function start(): void;
declare function init(): void;