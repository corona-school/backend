import { timingSafeEqual } from 'crypto';

// Compares a signature received in a request header with the one we computed, without leaking through
// the response time how much of it was correct. timingSafeEqual throws on different lengths, so check that first.
export function isSameSignature(received: string | string[] | undefined, expected: string): boolean {
    if (typeof received !== 'string') {
        return false;
    }
    const receivedBytes = Buffer.from(received);
    const expectedBytes = Buffer.from(expected);
    return receivedBytes.length === expectedBytes.length && timingSafeEqual(receivedBytes, expectedBytes);
}
