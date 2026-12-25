export function nativeStream(google, model, args, tool, callId) {
  const frames = google ? [
    { candidates: [{ index: 0, content: { role: 'model', parts: [args
      ? { functionCall: { id: callId, name: tool, args }, thoughtSignature: 'fixture-signature' }
      : { text: '已完成' }] } }] },
    { candidates: [{ index: 0, content: { role: 'model', parts: [] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 5, totalTokenCount: 13 } },
  ] : [
    { type: 'message_start', message: { type: 'message', role: 'assistant', model, id: 'local-response', content: [],
      stop_reason: null, usage: { input_tokens: 8, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: args
      ? { type: 'tool_use', id: callId, name: tool, input: {} } : { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: args
      ? { type: 'input_json_delta', partial_json: JSON.stringify(args) } : { type: 'text_delta', text: '已完成' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: args ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ];
  return frames.map(frame => (google ? '' : 'event: ' + frame.type + '\n') + 'data: ' + JSON.stringify(frame) + '\n\n').join('');
}

export function responsesStream(model, call, tool, callId, { reasoning, args = {} } = {}) {
  const id = call ? 'first' : 'last';
  const index = reasoning ? 1 : 0;
  const item = call ? { type:'function_call', id:'fc_1', call_id:callId, name:tool, arguments:'' }
    : { type:'message', id:'msg_2', role:'assistant', content:[] };
  const events = [
    { type:'response.created', response:{id,created_at:1,model} },
    ...(reasoning ? [
      { type:'response.output_item.added', output_index:0, item:{type:'reasoning',id:reasoning.id,summary:[],status:'in_progress'} },
      { type:'response.output_item.done', output_index:0, item:{...reasoning,status:'completed'} },
    ] : []),
    { type:'response.output_item.added', output_index:index, item:{...item,status:'in_progress'} },
    { type:call?'response.function_call_arguments.delta':'response.output_text.delta', item_id:item.id,
      output_index:index, content_index:0, delta:call?JSON.stringify(args):'Done' },
    { type:'response.output_item.done',output_index:index,item:{...item,status:'completed',
      ...(call ? {arguments:JSON.stringify(args)} : {content:[{type:'output_text',text:'Done'}]})} },
    { type:'response.completed', response:{id,model,status:'completed',usage:{input_tokens:8,output_tokens:5,total_tokens:13}} },
  ];
  return events.map(row=>'data: '+JSON.stringify(row)+'\n\n').join('');
}
