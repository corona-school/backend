import { isSameSignature } from './signature';

describe('isSameSignature', () => {
    it('accepts the expected signature', () => {
        expect(isSameSignature('v0=abc123', 'v0=abc123')).toBe(true);
    });

    it.each([
        ['one changed character', 'v0=abc124'],
        ['a different case', 'v0=ABC123'],
        ['a shorter value', 'v0=abc'],
        ['a longer value', 'v0=abc1234'],
        ['the same number of characters but more bytes', 'v0=abc12é'],
        ['an empty value', ''],
        ['a missing header', undefined],
        ['a repeated header', ['v0=abc123', 'v0=abc123']],
    ])('rejects %s', (_, received) => {
        expect(isSameSignature(received, 'v0=abc123')).toBe(false);
    });
});
