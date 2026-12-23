import {Transform} from 'node:stream';
import {Buffer} from 'node:buffer';

import {createTextEncoder, streamize} from './encoder.js';

export {createTextEncoder as TextEncoder};

const STREAMING = {stream: true};
const asBuffer = bytes => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

// Cache only default, stateless calls. Never share stream state or arbitrary options.
const encoders = new Map(), decoders = new Map();

const createCached = (cache, Codec, label = 'utf-8', options) => {
	if (options) return new Codec(label, options);

	let codec = cache.get(label);
	if (!codec) {
		codec = new Codec(label);
		if (cache.size >= 64) cache.delete(cache.keys().next().value);
		cache.set(label, codec);
	}
	return codec;
};

/** @type {Uint8Array} */
let sharedBuffer;

/**
 * @param {string} text
 * @param {string} label
 * @param {{ fatal?: boolean }} [options]
 * @return {Buffer}
 */
export const encode = (text, label, options) => {
	const encoder = createCached(encoders, createTextEncoder, label, options);

	sharedBuffer ??= new Uint8Array(4096);
	if (typeof text === 'string' && text.length <= sharedBuffer.length / (encoder.encoding === 'gb18030' ? 4 : 2) && encoder.encoding !== 'utf-8') {
		const {written} = encoder.encodeInto(text, sharedBuffer);
		return Buffer.from(sharedBuffer.subarray(0, written));
	}
	return asBuffer(encoder.encode(text));
};

/**
 * @param {Buffer} bytes
 * @param {string} label
 * @param {TextDecodeOptions} [options]
 * @return {string}
 */
export const decode = (bytes, label, options) => createCached(decoders, TextDecoder, label, options).decode(bytes);

const transformer = (convert, end) => {
	const run = (callback, chunk) => {
		let result;
		try {
			result = chunk === undefined ? end() : convert(chunk);
		} catch (error) {
			callback(error);
			return;
		}
		callback(null, result.length ? result : undefined);
	};

	return new Transform({
		decodeStrings: false,
		transform(chunk, _, callback) {run(callback, chunk);},
		flush(callback) {run(callback);}
	});
};

/**
 * @param {string} label
 * @param {{ fatal?: boolean }} [options]
 * @return {Transform}
 */
export const encodeStream = (label, options) => {
	const push = streamize(createTextEncoder(label, options));
	return transformer(chunk => {
		if (typeof chunk !== 'string') throw new TypeError('expect strings');
		return asBuffer(push(chunk));
	}, () => asBuffer(push('', true)));
};

/**
 * @param {string} label
 * @param {TextDecodeOptions} [options]
 * @return {Transform}
 */
export const decodeStream = (label, options) => {
	const decoder = new TextDecoder(label, options);
	return transformer(chunk => decoder.decode(chunk, STREAMING), () => decoder.decode()).setEncoding('utf8');
};

export default {encode, decode, encodeStream, decodeStream};
