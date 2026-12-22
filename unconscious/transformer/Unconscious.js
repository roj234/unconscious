"use strict";

import {normalizePath} from "@roj234/shared/path";

import t from "@babel/types";
import {generate as babelGenerate} from '@babel/generator';
import babelModuleImports from "@babel/helper-module-imports";
import babelAnnotateAsPure from "@babel/helper-annotate-as-pure";
import {ID_CLASSLIST, ID_EVENTHANDLER, ID_NAMESPACE, ID_STYLELIST} from "../constant.js";
import {cleanJSXText, escapeHtmlAttr, escapeHtmlText} from "@roj234/shared/strings";

const getContext = (pass, name) => pass.get('unconscious/babel-jsx/'+name);
const setContext = (pass, name, v) => pass.set('unconscious/babel-jsx/'+name, v);

/**
 *
 * @param {string} s
 * @return {string}
 */
function intellijCompat(s) {
	if (s === "dangerouslySetInnerHTML") return "innerHTML";
	return s === "className" ? "class" : s;
}

const HTML_VOID = new Set("area,base,br,col,embed,hr,img,input,link,meta,source,track,wbr".split(","));
const SVG_TAGS = new Set([
	"svg", "g", "defs", "desc", "title", "symbol", "use", "path", "rect",
	"circle", "ellipse", "line", "polyline", "polygon", "text", "tspan",
	"linearGradient", "radialGradient", "stop", "clipPath", "mask", "pattern",
	"marker", "filter", "image", "switch", "foreignObject"
]);

function generateStaticHTML(node) {
	if (t.isJSXText(node)) {
		return escapeHtmlText(cleanJSXText(node.value));
	}
	if (t.isJSXElement(node)) {
		let tagName = node.openingElement.name.name;
		if (t.isJSXNamespacedName(node.openingElement.name)) {
			// Simple handling: use full tag for now, browser innerHTML handles common cases
			tagName = node.openingElement.name.namespace.name + ":" + tagName;
		}

		// TODO may this handle decorator or whatever?
		let attrs = node.openingElement.attributes
			.filter(attr => t.isJSXAttribute(attr) && attr.name.name !== "ref")
			.map(attr => {
				let name = attr.name.name;
				if (t.isJSXNamespacedName(attr.name)) {
					name = attr.name.namespace.name + ":" + name;
				}
				name = intellijCompat(name);
				let val = attr.value;
				if (val?.expression) val = val.expression;
				let valStr = "";
				if (val) {
					if (t.isStringLiteral(val)) {
						valStr = val.value;
					} else if (t.isNumericLiteral(val) || t.isBooleanLiteral(val)) {
						valStr = val.value.toString();
					} else {
						console.log("Unsupported literal converting HTML", val);
					}
				}
				return valStr ? `${name}="${escapeHtmlAttr(valStr)}"` : name;
			})
			.join(" ");

		const childrenHtml = node.children.map(generateStaticHTML).join("");
		return `<${tagName}${attrs ? " " + attrs : ""}>${childrenHtml}` + (HTML_VOID.has(tagName)?"":`</${tagName}>`);
	}
	if (t.isJSXFragment(node)) {
		return node.children.map(generateStaticHTML).join("");
	}

	if (t.isJSXExpressionContainer(node))
		node = node.expression;
	if (isStaticAttribute(node)) {
		return typeof node.value === 'string' ? escapeHtmlText(node.value) : String(node.value);
	}

	throw new Error("Unknown element type");
}

function isStaticAttribute(val) {
	if (t.isJSXExpressionContainer(val))
		val = val.expression;

	return t.isStringLiteral(val) || t.isNumericLiteral(val) || t.isBooleanLiteral(val) || t.isNullLiteral(val) || !val;
}

function isStaticJSX(path, isChild) {
	let result = true;

	if (path.isJSXElement()) {
		const { node } = path.get("openingElement");

		const binding = path.scope.getBinding(node.name.name);
		if (binding) return false;

		if (node.attributes && !node.attributes.every(attr => {
			const name = attr.name?.name;

			// may JSXSpreadAttribute
			if (name == null) return false;

			if (name === "ref") {
				result = attr.value;
				return !isChild;
			}

			return isStaticAttribute(attr.value);
		})) {
			return false;
		}
	}

	return path.get("children").every(childPath => {
		const child = childPath.node;
		if (t.isJSXText(child) || isStaticAttribute(child)) {
			return true;
		}

		if (t.isJSXElement(child) || t.isJSXFragment(child)) {
			return isStaticJSX(childPath, true);
		}

		return false;
	}) && result;
}

/**
 *
 * @param {string} char
 * @return {boolean}
 */
function isFirstCharUpperCase(char) {
	const charCode = char.charCodeAt(0);
	return charCode >= 65 && charCode <= 90;
}

/**
 *
 * @param {t.Expression[]} args
 * @param {import('VitePlugin.mjs').File} file
 * @param {number} i
 */
function transformJsxChildrenArguments(args, file, i) {
	for (; i < args.length; i++) {
		const x = args[i];
		if (t.isJSXSpreadChild(x)) {
			args[i] = t.spreadElement(x.expression);
		}

		if (!file.opts.micro) {
			/*if (t.isConditionalExpression(x)) {
				if (x.test?.callee?.name !== "AS_IS") {
					args[i] = t.callExpression(getContext(file, 'id/computed')(), [
						t.arrowFunctionExpression([], x)
					]);
				} else {
					x.test = x.test.arguments[0];
				}
			} else */if (t.isArrowFunctionExpression(x)) {
				args[i] = t.callExpression(getContext(file, 'id/computed')(), [
					x
				]);
			}
		}
	}
}

function createPlugin(_, options) {
	// 【expr ?? default】 in ES2015
	const { modulePath = "unconscious" } = options;

	let staticHtmlHandle = function (path, file) {
		// Skip top-level element
		if (path.scope === this.rootScope) return;

		const resultOrRef = isStaticJSX(path);
		if (resultOrRef && path.node.children.length) {
			const html = generateStaticHTML(path.node);
			if (html) {
				let factory = this.existingStaticHtml.get(html);
				if (!factory) {
					factory = this.rootScope.generateUidIdentifier('__staticHTML');
					const factoryInit = t.callExpression(getContext(file, 'id/clone')(), [t.stringLiteral(html)]);
					babelAnnotateAsPure.default(factoryInit);
					this.rootScope.push({
						id: factory,
						init: factoryInit,
						kind: 'const',  // 可选，默认是 'let'
					});
					this.existingStaticHtml.set(html, factory);
				}

				let replaceNode = t.callExpression(factory, []);

				if (t.isJSXExpressionContainer(resultOrRef)) {
					replaceNode = t.assignmentExpression("=", resultOrRef.expression, replaceNode);
				}

				path.replaceWith(t.inherits(replaceNode, path.node));
				return true;
			}
		}
	};

	return {
		name: "unconscious",
		visitor: {
			Program: {
				enter(path, state) {
					this.rootScope = path.scope;
					/**
					 * @type {Map<string, Node>}
					 */
					this.existingStaticHtml = new Map;
					this.namespaces = [];

					// 按需导入
					lazyImport("id/one", "createElement");
					lazyImport("id/many", "createFragment");
					lazyImport("id/component", "createComponent");
					lazyImport("id/computed", "$computed");
					lazyImport("id/computedNoTrack", "$computedNoTrack");
					lazyImport("id/deco/left", "_left");
					lazyImport("id/deco/middle", "_middle");
					lazyImport("id/deco/right", "_right");
					lazyImport("id/deco/prevent", "_prevent");
					lazyImport("id/deco/stop", "_stop");
					lazyImport("id/deco/children", "_children");
					lazyImport("id/deco/delegate", "_delegate");
					lazyImport("id/eldeco/style", "_stylesBehaviour");
					lazyImport("id/eldeco/class", "_classesBehaviour");
					lazyImport("id/eldeco/className", "_classesBehaviour");
					lazyImport("id/watch", "$watch");
					lazyImport("id/disposable", "$cleanup");
					lazyImport("id/clone", "kloneNode");
					lazyImport("id/dummyCallback", "AS_IS");

					lazyImport("id/$vforeach", "$vforeach", "unconscious/common/vforeach.js");
					lazyImport("id/$vforElse", "$vforElse", "unconscious/common/vforeach.js");

					function lazyImport(id, functionName, mod = modulePath) {
						setContext(state, id, () => {
							const ast = babelModuleImports.addNamed(path, functionName, mod, {
								importedInterop: "uncompiled",
								importPosition: "after"
							});

							setContext(state, id, () => t.cloneNode(ast));
							return ast;
						});
					}
				},

				exit(path, state) {
					const allowHMR = path.hub.file.metadata.allowHMR;
					if (!allowHMR) return;

					const components = getContext(state, "knownComponents")?.map(t.stringLiteral);
					if (!components) return;

					const ast = t.ifStatement(t.identifier("import.meta.hot"), t.expressionStatement(
						t.callExpression(t.identifier("import.meta.hot.accept"), [
							t.arrowFunctionExpression([t.identifier("newModule")],
								t.callExpression(t.identifier("__HMR.updateComponent"), [
									getFileName(path, state),
									t.identifier("newModule"),
									t.arrayExpression(components)
								]))
						])
					));
					path.pushContainer('body', ast);
				}
			},

			/**
			 * 添加调试信息
			 */
			JSXOpeningElement(path, state) {
				if (state.opts.envName !== "development") return;

				const attributes = [];
				if (isThisAllowed(path.scope)) {
					attributes.push(t.jsxAttribute(
						t.jsxIdentifier("__self"),
						t.jsxExpressionContainer(t.thisExpression())
					));
				}

				attributes.push(t.jsxAttribute(
					t.jsxIdentifier("__source"),
					t.jsxExpressionContainer(makeDebugInfo(path, state))
				));

				path.pushContainer("attributes", attributes);
			},

			JSXFragment: {
				exit(path, file) {
					if (staticHtmlHandle.call(this, path, file)) return;

					// createFragment(...children)
					const args = t.react.buildChildren(path.node);
					transformJsxChildrenArguments(args, file, 0);
					const callExpr = call(file, "many", args);
					path.replaceWith(t.inherits(callExpr, path.node));
				}
			},
			JSXElement: {
				enter(path, file) {
					const ns = this.namespaces;
					if (!ns.length && staticHtmlHandle.call(this, path, file)) return;

					const node = path.get("openingElement");
					if (node.node.name.name === 'svg') ns.push('svg');
					if (node.node.name.name === 'math') ns.push('math');
				},
				exit(path, file) {
					const node = path.get("openingElement");

					let methodName = "one", ast;

					const tag = node.node.name;
					const NAMESPACE_SHORTHAND = {
						svg: "1",
						math: "2"
					};

					let tagName = tag.name, namespace;

					if (tagName.name) {
						namespace = tag.namespace.name;

						tagName = tagName.name;
					} else {
						const ns = this.namespaces;
						if (ns.length) namespace = ns.at(-1);
						namespace ||= SVG_TAGS.has(tagName) ? 'svg' : '';
						if (tagName === 'svg') ns.pop();
						if (tagName === 'math') ns.pop();

						if (isFirstCharUpperCase(tagName)) {
							// 创建组件
							methodName = "component";
							ast = t.identifier(tagName);
						}
					}

					if (namespace) {
						const v = NAMESPACE_SHORTHAND[namespace];
						if (null == v) throw path.buildCodeFrameError('不支持的namespace声明 '+namespace);
						node.pushContainer("attributes", t.jsxAttribute(
							t.jsxIdentifier(ID_NAMESPACE),
							t.stringLiteral(v)
						));
					}

					const args = [ast ?? t.stringLiteral(tagName)];
					const ctx = {
						isHTMLElement: methodName !== "component",
						decorators: []
					}

					const props = buildAttributes(file, node.get("attributes"), ctx);
					if (props != null) args.push(props);

					const children = t.react.buildChildren(path.node);
					if (children.length) {
						if (props == null) {
							args.push(t.nullLiteral());
						}
						args.push(...children);
					}

					if (ctx.isHTMLElement) transformJsxChildrenArguments(args, file, 2);

					let callExpr = call(file, methodName, args);
					// FIXME 返回第一个，还是返回最后一个？
					if (ctx.ref) {
						callExpr = t.assignmentExpression("=", ctx.ref, callExpr);
					}

					for (const decorator of ctx.decorators) {
						const name = decorator.shift().name;
						let expr;
						if (getContext(file, 'id/eldeco/'+name) != null) {
							expr = getContext(file, 'id/eldeco/'+name)();
						} else {
							expr = t.identifier(name);
						}
						callExpr = t.callExpression(expr, [callExpr, ...decorator]);
					}

					path.replaceWith(t.inherits(callExpr, path.node));
				}
			},

			// 处理函数声明和箭头函数表达式
			FunctionExpression: unwatchOnDispose,
			ArrowFunctionExpression: unwatchOnDispose,
			FunctionDeclaration: unwatchOnDispose,

			CallExpression(path, state) {
				if (state.opts.micro) return;

				const importedName = isUnconsciousFunction(path, ["$vforeach", "$vforElse"]);
				if (importedName) {
					path.node.callee = getContext(state, "id/"+importedName)();
					return;
				}

				const args = path.node.arguments;

				if (isUnconsciousFunction(path, "$computed")) {
					if (args.length >= 2 && !isNullOrUndefinedLiteral(args[1])) {
						path.node.callee = getContext(state, "id/computedNoTrack")();
					}
					return;
				}

				// $derived(a.b) => $derived(a, "b")
				if (isUnconsciousFunction(path, "$derived")) {
					if (args.length !== 1) return;
					const target = args[0];
					if (!t.isMemberExpression(target) || t.isOptionalMemberExpression(target)) return;
					if (t.isSuper(target.object)) return;

					let key;
					if (target.computed) {
						if (!t.isExpression(target.property)) return;
						key = target.property;
					} else {
						if (!t.isIdentifier(target.property)) return;
						key = t.stringLiteral(target.property.name);
					}
					path.node.arguments = [target.object, key];
				}
			},

			ExportDefaultDeclaration(path, state) {
				const development = state.opts.envName === "development";
				if (!development) return;

				const decl = path.node.declaration;
				if (t.isFunctionDeclaration(decl)) {
					componentHMR('default', path.get('declaration'), state);
				}
			},
			ExportNamedDeclaration(path, state) {
				const development = state.opts.envName === "development";
				if (!development) return;

				const decl = path.node.declaration;
				if (t.isFunctionDeclaration(decl)) {
					const componentId = decl.id.name;
					componentHMR(componentId, path.get('declaration'), state);
				}

				if (t.isVariableDeclaration(decl)) {
					let i = 0;
					for (const declarator of decl.declarations) {
						if (declarator.init && t.isIdentifier(declarator.id)
							&& (t.isArrowFunctionExpression(declarator.init) || t.isFunctionExpression(declarator.init))) {
							const componentId = declarator.id.name;
							componentHMR(componentId, path.get('declaration.declarations.'+i+'.init'), state);
						}

						i++;
					}
				}
			},

			// a && b => a ? b : null
			JSXExpressionContainer(path) {
				const expr = path.get('expression');
				if (!expr.isLogicalExpression() || expr.node.operator !== '&&') return;

				const rightPath = expr.get('right');
				// TODO 这里也许可以检测JSX或字符串，可能太严格了
				if (rightPath.isLogicalExpression() || rightPath.isConditionalExpression()) return;

				expr.replaceWith(t.conditionalExpression(
					expr.node.left,
					expr.node.right,
					t.nullLiteral()
				));
			}
		}
	};
}

/**
 * 判断该调用是不是对 unconscious 模块指定导出的直接调用（支持别名导入）
 * @param {import('@babel/traverse').NodePath} path CallExpression 路径
 * @param {string | string[]} name 导出名（如 "$computed"）
 * @return {string | false}
 */
function isUnconsciousFunction(path, name) {
	const callee = path.node.callee;
	if (!t.isIdentifier(callee)) return false;

	const binding = path.scope.getBinding(callee.name);
	if (binding?.kind !== "module") return false;

	const source = binding.path.parent.source.value;
	if (source !== "unconscious") return false;

	const imported = binding.path.node.imported;
	const importedName = imported ? imported.name ?? imported.value : callee.name;
	return (typeof name === 'string' ? importedName === name : name.includes(importedName)) && importedName;
}

const isNullOrUndefinedLiteral = node =>
	t.isNullLiteral(node)
	|| (t.isIdentifier(node) && node.name === "undefined")
	|| (t.isUnaryExpression(node) && node.operator === "void");

const isJSX = node => t.isJSXElement(node) || t.isJSXFragment(node);
function containsJSX(node) {
	if (isJSX(node)) return true;

	let found = false;
	t.traverseFast(node, (n) => {
		if (found) return false;
		if (t.isFunction(n)) return false;
		if (isJSX(n)) {
			found = true;
			return false;
		}
	});
	return found;
}

/** return 后面的表达式"是否可能是 JSX"——支持追踪局部变量绑定 */
function exprMayBeJSX(path, seen = new Set()) {
	if (containsJSX(path.node)) return true;
	if (!path.isIdentifier()) return false;

	const binding = path.scope.getBinding(path.node.name);
	if (!binding || seen.has(binding)) return false;// 防止循环
	seen.add(binding);

	if (!binding.path.isVariableDeclarator()) return false;
	if (!t.isIdentifier(binding.path.node.id)) return false;

	const init = binding.path.get("init");
	if (init.isExpression() && exprMayBeJSX(init, seen)) return true;

	for (const v of binding.constantViolations) {
		if (v.isAssignmentExpression({ operator: "=" })) {
			if (exprMayBeJSX(v.get("right"), seen)) return true;
		}
	}
	return false;
}

function componentHMR(componentId, path, state) {
	const {node} = path;

	const name = componentId === "default" ? node.id?.name : componentId;
	if (!name || !isFirstCharUpperCase(name) || name.length === 1) return;

	const body = path.get("body");
	if (path.isArrowFunctionExpression()) {
		if (!exprMayBeJSX(body)) return;
	} else {
		if (body.isBlockStatement()) {
			if (body.node.directives?.some((d) => d.value.value === "no component")) return;
		}

		let jsx = false;
		path.traverse({
			Function(nested) {
				nested.skip();
			},
			ReturnStatement(ret) {
				const arg = ret.get("argument");
				if (arg.isExpression() && exprMayBeJSX(arg)) {
					jsx = true;
					ret.stop();
				}
			},
		});
		if (!jsx) return;
	}

	let components = getContext(state, "knownComponents");
	if (components == null) {
		components = [];
		setContext(state, "knownComponents", components);
	}
	components.push(componentId);

	if (node.params.length > 2) {
		throw path.buildCodeFrameError('组件函数声明至多具有两个参数');
	}

	if (!t.isBlockStatement(node.body)) {
		node.body = t.blockStatement([t.returnStatement(node.body)]);
	}

	if (t.isArrowFunctionExpression(node)) {
		node.type = "FunctionExpression";
		node.expression = false;
		node.generator = false;
	}

	let stateRepoName = path.scope.generateUidIdentifier("stateRepo");

	node.body.body.unshift(t.variableDeclaration("const", [
		t.variableDeclarator(stateRepoName,
			t.callExpression(t.identifier("__HMR.getPreviousState"), [
				t.identifier("arguments"),
				t.numericLiteral(node.params.length),
				getFileName(path, state),
				t.stringLiteral(componentId)
			]))
	]));

	let counter = new Map();
	const rootPath = path;
	path.traverse({
		Scope(path) {
			if (path.isFunction()) {
				path.skip();
			}
		},

		ReturnStatement(path) {
			if (!path.get('argument').node) {
				if (path.parentPath.node === rootPath.node.body) {
					throw path.buildCodeFrameError('组件必须返回"值"');
				}
				return;
			}

			const originalArg = path.node.argument;
			path.node.argument = t.callExpression(
				t.identifier("__HMR.wrapComponent"),
				[
					getFileName(rootPath, state),
					t.stringLiteral(componentId),
					stateRepoName,
					originalArg
				]
			);
		},

		CallExpression(path) {
			if (isUnconsciousFunction(path, "preserveState")) {
				const {arguments: args} = path.node;
				if (args.length !== 1 && args.length !== 2) {
					throw path.buildCodeFrameError('preserveState只允许提供1或2个参数');
				}

				if (args.length === 1) {
					const code = babelGenerate(args[0]).code;
					const index = counter.get(code) || 0;
					counter.set(code, index + 1);
					args.push(t.stringLiteral(code+"_"+index));
				}

				args.push(stateRepoName);
				return;
			}

			if (isUnconsciousFunction(path, "$state")) {
				const {arguments: args} = path.node;
				if (args.length > 1) throw path.buildCodeFrameError('$state 只接受初始值');

				if (!args.length) args.push(undefinedLiteral());

				const code = babelGenerate(args[0]).code;
				const index = counter.get(code) || 0;
				counter.set(code, index + 1);
				args.push(t.stringLiteral(code+"_"+index));
			}
		}
	});
}

function undefinedLiteral() {
	return t.unaryExpression("void", t.numericLiteral(0), true);
}

/**
 *
 * @param path
 * @param {import('VitePlugin.mjs').PluginPass} pass
 */
function unwatchOnDispose(path, pass) {
	const body = path.get('body');
	if (!body.isBlockStatement()) return;

	const cleanupCalls = [];
	const dependenciesMap = new Map();
	let returnStatement = null;
	const rootScope = body.scope;


	// 第一步：查找所有 $watchWithCleanup 调用
	body.traverse({
		CallExpression(callPath) {
			const callee = callPath.get('callee');
			if (!callee.isIdentifier({ name: '$watchWithCleanup' })) return;

			const binding = callPath.scope.getBinding("$watchWithCleanup");
			if (binding.kind !== "module" || binding.path.parent.source.value !== "unconscious") return;

			// 提取参数
			const [listArg, callbackArg, ...rest] = callPath.node.arguments;

			// 生成唯一回调名称
			const callbackId = path.scope.generateUidIdentifier("watchCallback");
			const variableId = t.isIdentifier(listArg) || (t.isArrayExpression(listArg) && listArg.elements.every(item => t.isIdentifier(item))) ? listArg : path.scope.generateUidIdentifier("watchState");

			// 替换原调用为 $watch
			callPath.replaceWith(
				t.callExpression(
					getContext(pass, 'id/watch')(),
					[variableId, callbackId, ...rest]
				)
			);

			// 收集依赖项和回调声明
			if (variableId !== listArg) {
				cleanupCalls.push({
					name: variableId,
					value: listArg,
				});
			}
			cleanupCalls.push({
				name: callbackId,
				value: callbackArg
			});

			dependenciesMap.set(callbackId.name, {
				list: variableId,
				callbackId
			});

			callPath.skip();
		},

		ReturnStatement(retPath) {
			if (!returnStatement && retPath.scope === rootScope) {
				returnStatement = retPath;
			}
		}
	});

	if (cleanupCalls.length === 0) return;

	// 第二步：生成回调函数声明
	const variableDeclarations = cleanupCalls.map(({ name, value }) => {
		return t.variableDeclarator(
			name,
			value
		);
	});

	body.unshiftContainer(
		'body',
		t.variableDeclaration('const', variableDeclarations)
	);

	// 第三步：处理返回语句
	if (returnStatement) {
		const returnArg = returnStatement.get('argument');
		const returnValue = returnArg.node;
		const returnValueId = t.isIdentifier(returnValue) ? returnValue : path.scope.generateUidIdentifier("returnValue");

		// 替换原始返回值为变量
		if (returnValue !== returnValueId) {
			returnStatement.insertBefore(
				t.variableDeclaration('const', [
					t.variableDeclarator(
						returnValueId,
						returnValue
					)
				])
			);
		}

		// 生成 $cleanup 调用参数
		const dependencies = [...dependenciesMap.values()].map(v => [
			v.list,
			v.callbackId
		]);

		for (let i = 0; i < dependencies.length; i++) {
			returnStatement.insertBefore(
				t.expressionStatement(
					t.callExpression(
						getContext(pass, 'id/disposable')(),
						[
							returnValueId,
							t.arrayExpression(dependencies[i])
						]
					)
				)
			);
		}

		// 替换原始返回值为变量
		returnArg.replaceWith(returnValueId);
	}
}

//region createElement语句生成
function buildAttributes(file, attribs, ctx) {
	const props = [];
	for (const attr of attribs) {
		accumulateAttribute(file, props, attr.node, ctx);
	}

	return props.length === 1
	&& t.isSpreadElement(props[0])
	&& !t.isObjectExpression(props[0].argument)

		? props[0].argument
		: props.length > 0
			? t.objectExpression(props)
			: null;
}

const TRUE = t.booleanLiteral(true);

/**
 *
 * @param pass
 * @param array
 * @param attribute
 * @param ctx
 */
function accumulateAttribute(pass, array, attribute, ctx) {
	function hasProto(node) {
		return node.properties.some(value => t.isObjectProperty(value, {
			computed: false,
			shorthand: false
		}) && (t.isIdentifier(value.key, {
			name: "__proto__"
		}) || t.isStringLiteral(value.key, {
			value: "__proto__"
		})));
	}

	if (t.isJSXSpreadAttribute(attribute)) {
		const arg = attribute.argument;
		if (t.isObjectExpression(arg) && !hasProto(arg)) {
			// 优化 {...{a:b}} 不过真的有必要吗？？写出这种代码的程序员应该自裁
			array.push(...arg.properties);
		} else {
			array.push(t.spreadElement(arg));
		}
		return;
	}

	// 处理value
	let value = attribute.value;
	if (value) {
		if (t.isJSXExpressionContainer(value)) {
			value = value.expression;
		}/* else {
			// stringLiteral
			value.value = value.value.replace(/\r\n\s+/g, " ");
			delete value.extra?.raw;
		}*/
	} else {
		value = TRUE;
	}

	let key = attribute.name;
	if (key._uc_isDecorator) {
		ctx.decorators.push(value === TRUE ? [key] : [key, value]);
		return;
	}

	// 处理name

	if (t.isJSXNamespacedName(key)) {
		let namespace = key.namespace.name;
		if (key.name.name === "reactive") {
			ctx.decorators.push([key.namespace, value]);
			return;
		}

		if (namespace === "class") namespace = ID_CLASSLIST;
		else if (namespace === "style") namespace = ID_STYLELIST;
		else namespace += ":";

		namespace += key.name.name;

		key = /[:/#-]/.test(namespace) ? t.stringLiteral(namespace) : t.identifier(namespace);
	} else {
		if (key.name === "ref") {
			ctx.ref = value;
			return;
		}

		if (key._uc_names) {
			// onclick.left
			const arr = key._uc_names;

			function isEventProperty(name) {
				return name === "once" || name === "passive" || name === "capture" || name === "noPassive";
			}

			const eventProperties = [];

			if (value.value === true) {
				//FIXME 我为什么要这么做？
				//value = getContext(pass, 'id/dummyCallback')();
			}

			for (let i = arr.length - 1; i >= 0; i--) {
				const decorator = arr[i];
				if (typeof decorator !== 'string') continue;

				if (isEventProperty(decorator)) {
					eventProperties.push(t.objectProperty(
						t.identifier(decorator.replace("no", "").toLowerCase()),
						t.booleanLiteral(!decorator.startsWith("no"))
					));
				} else {
					let expr;
					if (getContext(pass, 'id/deco/'+decorator) != null) {
						expr = getContext(pass, 'id/deco/'+decorator)();
					} else {
						expr = t.identifier(decorator);
					}

					const otherArg = Array.isArray(arr[i+1]) ? arr[i+1] : [];
					value = t.callExpression(expr, [value, ...otherArg]);
				}
			}

			if (eventProperties.length) {
				eventProperties.push(t.objectProperty(
					t.identifier("f"),
					value
				));
				value = t.objectExpression(eventProperties);
			}

			key = t.identifier(key.name);
		}

		if (ctx.isHTMLElement && key.name.startsWith("on")) {
			key.name = ID_EVENTHANDLER+key.name.substring(2).toLowerCase();
			for (let arrayElement of array) {
				if (arrayElement.key.name === key.name) {
					if (!t.isArrayExpression(arrayElement.value)) {
						arrayElement.value = t.arrayExpression([arrayElement.value]);
					}
					arrayElement.value.elements.push(value);
					return;
				}
			}
		}
		if (key.name.includes("-")) {
			// aria-xxx
			key = t.stringLiteral(key.name);
		} else {
			// FIXME add robust!
			// Preserve original case for ID_NAMESPACE and other special identifiers
			const first = key.name;
			if (ctx.isHTMLElement && first !== ID_EVENTHANDLER && !first.startsWith("on")) {
				key.name = intellijCompat(key.name);
			}

			key.type = "Identifier";
		}
	}

	const first = key.name?.name ?? key.name ?? key.value ?? '';
	if (ctx.isHTMLElement && first[0] !== ID_EVENTHANDLER && !first.startsWith("on") && t.isArrowFunctionExpression(value)) {
		value = t.callExpression(getContext(pass, 'id/computed')(), [value]);
	}

	array.push(t.inherits(t.objectProperty(key, value), attribute));
}

function call(pass, name, args, pure = true) {
	const node = t.callExpression(getContext(pass, 'id/'+name)(), args);
	babelAnnotateAsPure.default(node);
	return node;
}
//endregion
//region 调试信息生成

function isDerivedClass(classPath) {
	return classPath.node.superClass !== null;
}
function isThisAllowed(scope) {
	do {
		const { path } = scope;
		if (path.isFunctionParent() && !path.isArrowFunctionExpression()) {
			if (!path.isMethod()) {
				return true;
			}
			if (path.node.kind !== "constructor") {
				return true;
			}
			return !isDerivedClass(path.parentPath.parentPath);
		}
		if (path.isTSModuleBlock()) {
			return false;
		}
	} while (scope = scope.parent);
	return true;
}

export function getFileName(path, state) {
	if (!state.fileNameIdentifier) {
		//const filename = state.filename ?? "";
		const { filename = "" } = state;

		const fileNameIdentifier = path.scope.generateUidIdentifier("_moduleId");
		path.scope.getProgramParent().push({
			id: fileNameIdentifier,
			init: t.stringLiteral(normalizePath(filename).join('/'))
		});
		state.fileNameIdentifier = fileNameIdentifier;
	}

	//AST.cloneNode(fileNameIdentifier);
	return state.fileNameIdentifier;
}

function makeDebugInfo(path, state) {
	const location = path.node.loc;
	if (!location) return path.scope.buildUndefinedNode();

	return makeTrace(getFileName(path, state), location.start.line, location.start.column);
}

function makeTrace(fileName, lineNumber, column0Based) {
	const fileLineLiteral = lineNumber != null ? t.numericLiteral(lineNumber) : t.nullLiteral();
	const fileColumnLiteral = column0Based != null ? t.numericLiteral(column0Based + 1) : t.nullLiteral();
	return t.objectExpression([
		t.objectProperty(t.identifier("file"), fileName),
		t.objectProperty(t.identifier("line"), fileLineLiteral),
		t.objectProperty(t.identifier("column"), fileColumnLiteral)
	]);
}
//endregion

export default createPlugin;