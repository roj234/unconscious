export type SendFunction = (packet: any, transfer?: Transferable[]) => void;

export class ClientEnvironment {
	constructor(send: SendFunction);
	registerSlot(id: string, parent: HTMLElement): void;
	receive(packet: any[]): void;
}
