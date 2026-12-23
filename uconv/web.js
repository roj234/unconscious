import {createTextEncoder, streamize} from './encoder.js';

export {createTextEncoder as TextEncoder};
export const {TextDecoder, TextDecoderStream} = globalThis;

export class TextEncoderStream extends TransformStream {
	encoding;

	constructor(label, options) {
		const encoder = createTextEncoder(label, options);
		const push = streamize(encoder);
		super({
			transform(chunk, controller) {
				const bytes = push(String(chunk));
				if (bytes.length) controller.enqueue(bytes);
			},
			flush(controller) {
				const bytes = push('', true);
				if (bytes.length) controller.enqueue(bytes);
			}
		});
		this.encoding = encoder.encoding;
	}
}

export const encodeStream = (label, options) => new TextEncoderStream(label, options);
export const decodeStream = (label, options) => new TextDecoderStream(label, options);
