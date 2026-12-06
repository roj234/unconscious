import {attach, computed, foreach, jsx, ServerEnvironment, state, update, valueOf,} from '@roj234/vudom';

function Counter() {
	const count = state(0);
	const doubled = computed(() => valueOf(count) * 2);
	const status = computed(() =>
		valueOf(count) % 2 === 0
			? jsx`<span class="badge even">偶数</span>`
			: jsx`<span class="badge odd">奇数</span>`
	);

	return jsx`
		<section class="card">
			<h2>1. 响应式与条件渲染</h2>
			<p>Count: <b>${count}</b> (x2 = ${doubled}) ${status}</p>
			<div class="row">
				<button onClick=${() => { count.value--; }}>-1</button>
				<button onClick=${() => { count.value++; }}>+1</button>
			</div>
		</section>
	`;
}

function TodoList() {
	let nextId = 3;
	const items = state([
		{ id: 1, text: '在 Worker 中运行响应式状态' },
		{ id: 2, text: '在主线程零逻辑渲染 DOM' },
	]);
	const draft = state('');
	/** @type {{ value: any }} */
	const inputRef = { value: null };
	const rectInfo = state('');

	const addTodo = () => {
		const text = valueOf(draft).trim();
		if (!text) return;
		items.push({ id: nextId++, text });
		draft.value = '';
		update(items);
		inputRef.value?.rpc('focus');
	};

	const removeTodo = (id) => {
		const arr = valueOf(items);
		const idx = arr.findIndex((it) => it.id === id);
		if (idx >= 0) {
			arr.splice(idx, 1);
			update(items);
		}
	};

	const reverseTodos = () => {
		valueOf(items).reverse();
		update(items);
	};

	const measureInput = async () => {
		if (!inputRef.value) return;
		const rect = await inputRef.value.rpc('getBoundingClientRect');
		rectInfo.value = `width=${Math.round(rect.width)}px, height=${Math.round(rect.height)}px`;
	};

	return jsx`
		<section class="card">
			<h2>2. foreach 列表 + 事件修饰符 + 异步 RPC</h2>
			<form class="row" onSubmit.prevent=${addTodo}>
				<input
					ref=${inputRef}
					type="text"
					placeholder="输入待办事项..."
					value=${draft}
					onInput=${(e) => { draft.value = e.target.value; }}
				/>
				<button type="submit">添加</button>
				<button type="button" onClick=${reverseTodos}>反转顺序</button>
				<button type="button" onClick=${measureInput}>RPC 测宽</button>
			</form>
			<p class="hint">${rectInfo}</p>
			<ul>
				${foreach(
					items,
					(item) => jsx`
						<li class="todo-item">
							<span>#${item.id} ${item.text}</span>
							<button onClick.stop=${() => removeTodo(item.id)}>删除</button>
						</li>
					`,
					(item) => item.id
				)}
			</ul>
		</section>
	`;
}

function CanvasDemo() {
	let rafId = 0;

	const onCanvasRef = async (stub) => {
		const offscreen = await stub.transferCanvas();
		const ctx = offscreen.getContext('2d');
		if (!ctx) return;

		let angle = 0;
		const draw = () => {
			const { width, height } = offscreen;
			ctx.clearRect(0, 0, width, height);
			ctx.fillStyle = '#0f172a';
			ctx.fillRect(0, 0, width, height);

			ctx.save();
			ctx.translate(width / 2, height / 2);
			ctx.rotate(angle);
			ctx.fillStyle = '#38bdf8';
			ctx.fillRect(-35, -35, 70, 70);
			ctx.restore();

			angle += 0.03;
			rafId = self.requestAnimationFrame(draw);
		};
		draw();
	};

	return jsx`
		<section class="card">
			<h2>3. OffscreenCanvas 逃生舱</h2>
			<canvas ref=${onCanvasRef} width="260" height="120"></canvas>
		</section>
	`;
}

function App() {
	return jsx`
		<div class="app">
			<${Counter} />
			<${TodoList} />
			<${CanvasDemo} />
		</div>
	`;
}

// region 这些仅用于初始化，环境会替你做好这些
const server = new ServerEnvironment((packet, transfer) => {
	self.postMessage(packet, transfer || []);
});

self.onmessage = (e) => {
	server.receive(e.data);
};

// 暴露给主线程切换挂载/卸载演示用（可选）
self.addEventListener('message', (e) => {
	if (e.data === 'toggle-mount') {
		if (unmount) {
			unmount();
			unmount = null;
		} else {
			unmount = attach('app', App);
		}
	}
});
// endregion

// 挂载到主线程注册的 "app" slot
let unmount = attach('app', App);
