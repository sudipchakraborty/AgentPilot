export type SpeechLocale = 'en-IN' | 'bn-IN';

export interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionConstructor = new () => Recognition;
type SpeechCallbacks = { transcript(text: string): void; error(message: string): void; end(): void };

export interface SpeechProvider {
  available: boolean;
  listen(locale: SpeechLocale, events: SpeechCallbacks): { stop(): void; abort(): void };
}

const speechErrors: Record<string, string> = {
  'not-allowed': 'Microphone permission was denied. Allow microphone access in your browser or type the command below.',
  'service-not-allowed': 'Your browser denied access to its speech provider. Type the command below.',
  'audio-capture': 'No microphone is available. Connect a microphone or type the command below.',
  'no-speech': 'No speech was detected. Try again or type the command below.',
  network: 'The speech provider could not connect. Check connectivity or type the command below.',
  'language-not-supported': 'The speech provider could not recognize this language. Choose another language or type the command below.',
};

/** Wraps one browser speech utterance. Capture only starts when listen is explicitly invoked. */
export function browserSpeechProvider(RecognitionApi: RecognitionConstructor | undefined): SpeechProvider {
  return {
    available: Boolean(RecognitionApi),
    listen(locale, events) {
      if (!RecognitionApi) throw new Error('Speech provider is unavailable in this browser. Type the command below.');
      const stream = new RecognitionApi();
      let active = true;
      stream.lang = locale;
      stream.continuous = false;
      stream.interimResults = false;
      stream.onresult = event => {
        const text = event.results[0]?.[0]?.transcript.trim();
        if (active && text) events.transcript(text);
      };
      stream.onerror = ({ error }) => {
        if (active && error !== 'aborted') events.error(speechErrors[error] || 'Speech recognition failed. Type the command below.');
      };
      stream.onend = () => {
        if (!active) return;
        active = false;
        events.end();
      };
      try { stream.start(); }
      catch { throw new Error('The speech provider could not start. Check microphone permissions or type the command below.'); }
      return {
        stop() { if (active) stream.stop(); },
        abort() {
          if (!active) return;
          active = false;
          stream.abort();
        },
      };
    },
  };
}

/** Discovers supported native speech recognition without starting capture. */
export function nativeSpeechProvider(scope: object = globalThis): SpeechProvider {
  const browser = scope as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  return browserSpeechProvider(browser.SpeechRecognition ?? browser.webkitSpeechRecognition);
}
