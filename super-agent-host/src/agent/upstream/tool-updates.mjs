/* AgentOrientedDSH 2f9dbf63c2 packages/llm/llm/src/content.ts
   Extracted from withoutDeveloperMessages through projectToolUpdates, types stripped.

MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
function withoutDeveloperMessages(messages) {
  const retained = messages.filter(message => message.role !== 'developer')
  return retained.length === messages.length ? messages : retained
}

function toolDeclarations(history) {
  const declarations = new Map(history.tools.map(tool => [tool.name, tool]))
  for (const update of history.updates) {
    for (const tool of update.additions) {
      if (!declarations.has(tool.name)) {
        // Later additions activate these definitions at their recorded position.
        declarations.set(tool.name, { ...tool, deferLoading: true })
      }
    }
  }

  return declarations
}

/** Rebuild declarations on removals or additions to an empty set, where the request prefix changes. */
function rebaseAdditionOnlyHistory(
  history,
  messages,
) {
  const available = new Map(history.tools.map(tool => [tool.name, tool]))
  let baseline = history.tools
  let retainedFrom = 0
  for (const [index, update] of history.updates.entries()) {
    const additions = new Map(update.additions.map(tool => [tool.name, tool]))
    let reset = available.size === 0 && additions.size > 0
    // Completeness was checked before projection; Session resolves every addition's definition.
    for (const block of messages.get(update.messageId)) {
      if (block.type === 'tool-addition') {
        const { deferLoading: _loading, ...tool } = additions.get(block.toolName)
        available.set(tool.name, tool)
      } else if (block.type === 'tool-removal') {
        if (!history.retainRemovals) reset = true
        available.delete(block.toolName)
      }
    }
    if (reset) {
      baseline = [...available.values()]
      retainedFrom = index + 1
    }
  }
  return retainedFrom === 0 ? history : { tools: baseline, updates: history.updates.slice(retainedFrom) }
}

/**
 * Construct provider declarations from session-folded history without changing logged active tools.
 * Unsupported routes and incomplete history use current declarations without developer updates.
 * Explicitly deferred declarations require an addition to activate them.
 * A rebuild makes previously activated declarations immediate; unactivated declarations stay deferred.
 * Addition-only routes rebuild on unverified withdrawals or additions to an empty set;
 * deferred declarations count as existing tools.
 * Later additions remain deferred and superseded tool blocks are omitted without dropping other content.
 * @param messages - complete request inputs, or the prefix selected for an auxiliary call.
 * @param tools - currently active tool schemas.
 * @param toolUpdate - the resolved route's update mode.
 * @param history - immutable state folded from committed headers and developer messages.
 * @returns provider declarations and the corresponding filtered history.
 */
export function projectToolUpdates(
  messages,
  tools,
  toolUpdate,
  history,
) {
  if (toolUpdate === undefined) {
    // Unsupported routes need immediately available tools and no update messages.
    let immediateTools = tools
    if (tools?.some(tool => tool.deferLoading === true)) {
      immediateTools = tools.map(({ deferLoading: _loading, ...tool }) => tool)
    }
    return { messages: withoutDeveloperMessages(messages), tools: immediateTools }
  }

  if (history === undefined) {
    // Current schemas alone cannot resolve definitions referenced by past updates.
    return { messages: withoutDeveloperMessages(messages), tools }
  }
  const updates = new Map(messages.flatMap(message => message.role === 'developer' ? [[message.id, message.content]] : []))
  if (history.updates.some(update => !updates.has(update.messageId))) {
    // An auxiliary prefix may omit updates needed to activate historical declarations.
    return { messages: withoutDeveloperMessages(messages), tools }
  }

  const projectedHistory = toolUpdate === 'addition-only' ? rebaseAdditionOnlyHistory(history, updates) : history
  const declarations = toolDeclarations(projectedHistory)
  const updateIds = new Set(history.updates.map(update => update.messageId))
  const retainedUpdateIds = new Set(projectedHistory.updates.map(update => update.messageId))
  // Deferred baseline tools still need their first addition to become available.
  const offered = new Set(projectedHistory.tools.filter(tool => !tool.deferLoading).map(tool => tool.name))
  const inactive = new Set()
  const projectedMessages = []
  for (const message of messages) {
    if (message.role !== 'developer') {
      projectedMessages.push(message)
      continue
    }
    // Earlier declaration series do not govern the current tool set.
    if (!updateIds.has(message.id)) continue

    let rewritten = false
    const content = message.content.flatMap((block) => {
      switch (block.type) {
        case 'tool-addition':
          if (!retainedUpdateIds.has(message.id) || !declarations.has(block.toolName)) return []
          if (inactive.delete(block.toolName)) {
            rewritten = true
            return [{ type: 'text', text: `Tool available again: ${block.toolName}.` }]
          }
          if (offered.has(block.toolName)) return []
          offered.add(block.toolName)
          return [block]
        case 'tool-removal':
          if (toolUpdate === 'in-history') return offered.delete(block.toolName) ? [block] : []
          if (!history.retainRemovals || !retainedUpdateIds.has(message.id) || !offered.has(block.toolName)) return []
          inactive.add(block.toolName)
          rewritten = true
          return [{ type: 'text', text: `Tool unavailable: ${block.toolName}. Do not call it until restored.` }]
        default:
          return [block]
      }
    })
    if (content.length === 0) continue
    if (!rewritten && content.length === message.content.length) {
      projectedMessages.push(message)
    } else {
      projectedMessages.push({ ...message, content })
    }
  }

  const unchanged = projectedMessages.length === messages.length
    && projectedMessages.every((message, index) => message === messages[index])
  return {
    messages: unchanged ? messages : projectedMessages,
    tools: [...declarations.values()],
  }
}
