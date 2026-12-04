import { strict as assert } from 'node:assert';
import test from 'node:test';
import { browserSpeechProvider, type Recognition } from '../web/voice.ts';

class MockRecognition implements Recognition {
  static latest: MockRecognition;
  lang = '';
  continuous = true;
  interimResults = true;
  onresult: Recognition['onresult'] = null;
  onerror: Recognition['onerror'] = null;
  onend: Recognition['onend'] = null;
  starts = 0;
  constructor() { MockRecognition.latest = this; }
  start() { this.starts += 1; }
  stop() { this.onend?.(); }
  abort() { this.onend?.(); }
}

test('opt-in Bengali speech only transcribes on explicit capture and is single-utterance', () => {
  const transcript: string[] = [];
  const provider = browserSpeechProvider(MockRecognition);
  assert.equal(provider.available, true);
  assert.equal(Boolean(MockRecognition.latest), false);
  const capture = provider.listen('bn-IN', { transcript: text => transcript.push(text), error: assert.fail, end() {} });
  const stream = MockRecognition.latest;
  assert.equal(stream.lang, 'bn-IN');
  assert.equal(stream.starts, 1);
  assert.equal(stream.continuous, false);
  assert.equal(stream.interimResults, false);
  stream.onresult?.({ results: [[{ transcript: 'অবস্থা Nandini' }]] });
  assert.deepEqual(transcript, ['অবস্থা Nandini']);
  capture.stop();
});

test('permission denial and missing speech API retain an actionable typed fallback', () => {
  const messages: string[] = [];
  browserSpeechProvider(MockRecognition).listen('en-IN', { transcript: assert.fail, error: error => messages.push(error), end() {} });
  MockRecognition.latest.onerror?.({ error: 'not-allowed' });
  assert.match(messages[0], /permission.*type/i);
  assert.equal(browserSpeechProvider(undefined).available, false);
  assert.throws(() => browserSpeechProvider(undefined).listen('en-IN', { transcript: assert.fail, error: assert.fail, end() {} }), /unavailable.*type/i);
});
