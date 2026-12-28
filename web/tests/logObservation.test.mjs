import test from 'node:test';
import assert from 'node:assert/strict';
import { logObservation } from '../src/autonomy/logObservation.ts';
import { observationText } from '../src/lib/observation.ts';

test('only the reviewed log message is quoted, with no request payload or sensitive lines', () => {
  const message = [
    '训练失败 /Users/example-private/train.py',
    'Authorization: Bearer private-data',
    'api_key=private',
    'https://private.example.com/?key=private',
    'person@private.example.com',
    '-----BEGIN PRIVATE KEY-----', 'private', '-----END PRIVATE KEY-----',
    'step 0',
  ].join('\n');
  const item = logObservation({id:'ev', node:'v7', task:'job', time:1234, level:'error', kind:'result',
    message, detail:{request:'private request payload'}});
  assert.equal(item.kind,'log');
  assert.deepEqual(item.refs,['ev','job']);
  const text = observationText(item);
  assert.doesNotMatch(text,/private|request|payload|Bearer/i);
  assert.match(text,/训练失败 ~\/train.py/);
  assert.match(text,/step 0/);
  assert.equal(logObservation({message, node:null}), undefined);
});
