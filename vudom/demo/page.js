import {ClientEnvironment} from '@roj234/vudom/client';

const worker = new Worker('./worker.js', { type: 'module' });
const client = new ClientEnvironment((packet, transfer) => {
	worker.postMessage(packet, transfer || []);
});

client.registerSlot('app', document.getElementById('app-slot'));

worker.onmessage = (e) => {
	client.receive(e.data);
};

document.getElementById('toggle-btn').addEventListener('click', () => {
	worker.postMessage('toggle-mount');
});