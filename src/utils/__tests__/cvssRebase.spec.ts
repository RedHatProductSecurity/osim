import { cvssDiffParts, cvssFromChoices, rebaseCvssScore, type CvssScoreSnapshot } from '@/utils/cvssRebase';

const base: CvssScoreSnapshot = {
  comment: '',
  cvss_version: 'V3',
  issuer: 'RH',
  score: 5.3,
  updated_dt: '2026-01-01T00:00:00Z',
  uuid: 'score-uuid',
  vector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:L/I:N/A:N',
};

describe('cvssDiffParts', () => {
  it('marks the score and the metrics that differ', () => {
    expect(cvssDiffParts(
      '7.5 CVSS:3.1/AV:N/AC:L/C:H',
      '9.1 CVSS:3.1/AV:N/AC:H/C:H',
    )).toEqual([
      { changed: true, text: '7.5' },
      { changed: false, text: ' ' },
      { changed: false, text: 'CVSS:3.1' },
      { changed: false, text: '/' },
      { changed: false, text: 'AV:N' },
      { changed: false, text: '/' },
      { changed: true, text: 'AC:L' },
      { changed: false, text: '/' },
      { changed: false, text: 'C:H' },
    ]);
  });

  it('leaves a non-vector conflict as plain text', () => {
    expect(cvssDiffParts('LOW', 'MODERATE')).toEqual([{ changed: false, text: 'LOW' }]);
  });

  it('keeps comment-like CVSS text intact', () => {
    expect(cvssDiffParts(
      'Assessment CVSS:3.1/approved',
      'Assessment CVSS:3.1/rejected',
    )).toEqual([{ changed: false, text: 'Assessment CVSS:3.1/approved' }]);
  });
});

describe('rebaseCvssScore', () => {
  it('keeps a local comment and the server vector when only the comment was edited', () => {
    const local = { ...base, comment: 'analyst note' };
    const server = {
      ...base,
      score: 9.1,
      updated_dt: '2026-03-01T00:00:00Z',
      vector: 'CVSS:3.1/SERVER',
    };

    const result = rebaseCvssScore(base, local, server, 'Flaw RH CVSSv3', 'flaw:RH:V3');

    expect(result.conflicts).toEqual([]);
    expect(result.merged).toMatchObject({
      comment: 'analyst note',
      score: 9.1,
      vector: 'CVSS:3.1/SERVER',
    });
  });

  it('keeps a local edit and the server token when the server score is unchanged', () => {
    const local = { ...base, score: 7.5, vector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:N/A:N' };
    const server = { ...base, updated_dt: '2026-03-01T00:00:00Z' };

    const result = rebaseCvssScore(base, local, server, 'Flaw RH CVSSv3', 'flaw:RH:V3');

    expect(result.conflicts).toEqual([]);
    expect(result.merged).toMatchObject({
      updated_dt: '2026-03-01T00:00:00Z',
      uuid: 'score-uuid',
      vector: local.vector,
    });
  });

  it('asks when both sides changed the vector', () => {
    const local = { ...base, score: 7.5, vector: 'CVSS:3.1/MINE' };
    const server = { ...base, score: 9.1, updated_dt: '2026-03-01T00:00:00Z', vector: 'CVSS:3.1/SERVER' };

    const result = rebaseCvssScore(base, local, server, 'Flaw RH CVSSv3', 'flaw:RH:V3');

    expect(result.merged).toBeNull();
    expect(result.conflicts).toEqual([
      expect.objectContaining({
        field: 'vector',
        id: 'flaw:RH:V3:vector',
        mine: '7.5 CVSS:3.1/MINE',
        server: '9.1 CVSS:3.1/SERVER',
      }),
    ]);
  });

  it('treats a blank comment and null as the same value', () => {
    const local = { ...base, comment: '' };
    const server = { ...base, comment: null, updated_dt: '2026-03-01T00:00:00Z' };

    const result = rebaseCvssScore({ ...base, comment: null }, local, server, 'Flaw RH CVSSv3', 'flaw:RH:V3');

    expect(result.conflicts).toEqual([]);
  });

  it('adopts a matching score created on both sides', () => {
    const local = { ...base, updated_dt: null, uuid: null };
    const server = { ...base, uuid: 'server-score' };

    const result = rebaseCvssScore(undefined, local, server, 'Flaw RH CVSSv3', 'flaw:RH:V3');

    expect(result.conflicts).toEqual([]);
    expect(result.merged).toMatchObject({ uuid: 'server-score' });
  });

  it('asks when a new local score differs from the server score', () => {
    const local = { ...base, uuid: null, vector: 'CVSS:3.1/MINE' };
    const server = { ...base, vector: 'CVSS:3.1/SERVER' };

    const result = rebaseCvssScore(undefined, local, server, 'Affect RH CVSSv3', 'affect-1:RH:V3');

    expect(result.conflicts).toEqual([
      expect.objectContaining({ field: 'vector', id: 'affect-1:RH:V3:vector' }),
    ]);
  });

  it('keeps an untouched blank draft comment when adopting a create conflict', () => {
    const local = { ...base, comment: '', uuid: null, vector: 'CVSS:3.1/MINE' };
    const server = { ...base, comment: 'server note', vector: 'CVSS:3.1/SERVER' };

    const result = rebaseCvssScore(undefined, local, server, 'Flaw RH CVSSv3', 'flaw:RH:V3');

    expect(result.conflicts).toEqual([
      expect.objectContaining({ field: 'vector', id: 'flaw:RH:V3:vector' }),
    ]);
    expect(result.formEdits).toEqual(['vector']);
  });

  it('silently keeps the server comment when only the draft vector was edited', () => {
    const local = { ...base, comment: '', score: 7.5, uuid: null, vector: 'CVSS:3.1/MINE' };
    const server = {
      ...base,
      comment: 'server note',
      score: 7.5,
      uuid: 'server-score',
      vector: 'CVSS:3.1/MINE',
    };

    const result = rebaseCvssScore(undefined, local, server, 'Flaw RH CVSSv3', 'flaw:RH:V3');

    expect(result.conflicts).toEqual([]);
    expect(result.merged).toMatchObject({
      comment: 'server note',
      uuid: 'server-score',
      vector: 'CVSS:3.1/MINE',
    });
  });

  it('adopts a server deletion when the local score was not edited', () => {
    const result = rebaseCvssScore(base, base, undefined, 'Flaw RH CVSSv3', 'flaw:RH:V3');

    expect(result.conflicts).toEqual([]);
    expect(result.remove).toBe(true);
    expect(result.merged).toBeNull();
  });

  it('offers a local edit of a score the server deleted', () => {
    const local = { ...base, comment: 'mine note', score: 7.5, vector: 'CVSS:3.1/MINE' };
    const result = rebaseCvssScore(base, local, undefined, 'Flaw RH CVSSv3', 'flaw:RH:V3');

    expect(result.conflicts).toEqual([
      expect.objectContaining({
        field: 'removed',
        id: 'flaw:RH:V3:removed',
        mine: '7.5 CVSS:3.1/MINE · mine note',
        server: 'Removed',
      }),
    ]);
  });

  it('deletes a cleared score when the server copy is unchanged', () => {
    const local = { ...base, score: null, vector: null };

    const result = rebaseCvssScore(base, local, base, 'Flaw RH CVSSv3', 'flaw:RH:V3');

    expect(result.conflicts).toEqual([]);
    expect(result.remove).toBe(true);
  });

  it('asks before deleting when the server changed the comment', () => {
    const local = { ...base, score: null, vector: null };
    const server = { ...base, comment: 'server note' };

    const result = rebaseCvssScore(base, local, server, 'Flaw RH CVSSv3', 'flaw:RH:V3');

    expect(result.remove).toBe(false);
    expect(result.conflicts).toEqual([
      expect.objectContaining({
        field: 'removed',
        id: 'flaw:RH:V3:removed',
        mine: 'Removed',
        server: `${server.score} ${server.vector} · server note`,
      }),
    ]);
  });

  it('offers one removal choice when clearing a score the server also changed', () => {
    const local = { ...base, comment: 'mine note', score: null, vector: null };
    const server = { ...base, comment: 'server note', vector: 'CVSS:3.1/SERVER' };

    const result = rebaseCvssScore(base, local, server, 'Flaw RH CVSSv3', 'flaw:RH:V3');

    expect(result.conflicts).toEqual([
      expect.objectContaining({ field: 'removed', id: 'flaw:RH:V3:removed' }),
    ]);
    expect(result.conflicts.some(conflict => conflict.field === 'vector')).toBe(false);
    expect(result.conflicts.some(conflict => conflict.field === 'comment')).toBe(false);
  });

  it('keeps the server uuid when confirming a deletion', () => {
    const local = { ...base, score: null, vector: null };
    const chosen = cvssFromChoices(local, base, ['vector'], { 'flaw:RH:V3:removed': 'mine' }, 'flaw:RH:V3');

    expect(chosen).toMatchObject({
      uuid: 'score-uuid',
      vector: null,
    });
  });

  it('clears only the uuid when keeping an edit of a server-deleted score', () => {
    const local = { ...base, score: 7.5, vector: 'CVSS:3.1/MINE' };
    const chosen = cvssFromChoices(
      local,
      undefined,
      [],
      { 'flaw:RH:V3:removed': 'mine' },
      'flaw:RH:V3',
    );

    expect(chosen).toMatchObject({
      score: 7.5,
      updated_dt: null,
      uuid: null,
      vector: 'CVSS:3.1/MINE',
    });
  });

  it('keeps the server score when rejecting a deletion', () => {
    const local = { ...base, score: null, vector: null };
    const server = { ...base, comment: 'server note' };
    const chosen = cvssFromChoices(
      local,
      server,
      ['vector'],
      { 'flaw:RH:V3:removed': 'server' },
      'flaw:RH:V3',
    );

    expect(chosen).toMatchObject({
      comment: 'server note',
      uuid: 'score-uuid',
      vector: base.vector,
    });
  });

  it('keeps the chosen vector and the server token', () => {
    const local = { ...base, score: 7.5, vector: 'CVSS:3.1/MINE' };
    const server = { ...base, score: 9.1, updated_dt: '2026-04-01T00:00:00Z', vector: 'CVSS:3.1/SERVER' };

    const chosen = cvssFromChoices(local, server, ['vector'], { 'flaw:RH:V3:vector': 'server' }, 'flaw:RH:V3');

    expect(chosen).toMatchObject({
      score: 9.1,
      updated_dt: '2026-04-01T00:00:00Z',
      vector: 'CVSS:3.1/SERVER',
    });
  });

  it('keeps the local vector and the server comment the form left alone', () => {
    const local = { ...base, score: 7.5, vector: 'CVSS:3.1/MINE' };
    const server = { ...base, comment: 'server note', score: 9.1, vector: 'CVSS:3.1/SERVER' };

    const chosen = cvssFromChoices(local, server, ['vector'], { 'flaw:RH:V3:vector': 'mine' }, 'flaw:RH:V3');

    expect(chosen).toMatchObject({
      comment: 'server note',
      score: 7.5,
      vector: 'CVSS:3.1/MINE',
    });
  });
});
