// Push-to-talk wrapper around the Web Speech API (Chrome, Edge, Safari).

/* eslint-disable @typescript-eslint/no-explicit-any */
export class VoiceCommander {
  readonly supported: boolean;
  private rec: any = null;

  constructor(
    private onPhrases: (alternatives: string[]) => void,
    private onError: (err: string) => void,
  ) {
    const SR = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    this.supported = !!SR;
    if (!SR) return;
    this.rec = new SR();
    this.rec.lang = 'en-GB';
    this.rec.continuous = false;
    this.rec.interimResults = false;
    this.rec.maxAlternatives = 3;
    this.rec.onresult = (e: any) => {
      const res = e.results[e.results.length - 1];
      const alts: string[] = [];
      for (let i = 0; i < res.length; i++) alts.push(res[i].transcript);
      this.onPhrases(alts);
    };
    this.rec.onerror = (e: any) => {
      if (e.error !== 'no-speech' && e.error !== 'aborted') this.onError(e.error);
    };
  }

  start() {
    try {
      this.rec?.start();
    } catch {
      /* already listening */
    }
  }

  stop() {
    try {
      this.rec?.stop();
    } catch {
      /* not listening */
    }
  }
}
