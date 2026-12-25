// Adapted from Hermes gateway/platforms/feishu.py @601e5f1d5 (see hermes.LICENSE).
import { createHash } from 'node:crypto';
import { tHost } from '../i18n/index.mjs';
export const digest = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const string = value => typeof value === 'string' ? value : '';
const clean = text => text.replaceAll('\0','').replace(/\bou_[a-z0-9_-]+/gi, () => tHost('im.feishuUser'));

export function admit(appId, event) {
  const { sender, message, tenant_key: tenant } = event;
  const open = sender?.sender_id?.open_id;
  if (event.app_id !== appId || !string(tenant) || sender?.tenant_key !== tenant ||
      sender.sender_type !== 'user' || !/^ou_[\w-]+$/.test(string(open)) ||
      message?.chat_type !== 'p2p' || !/^oc_[\w-]+$/.test(string(message.chat_id)) ||
      !/^om_[\w-]+$/.test(string(message.message_id))) return;
  return { tenant, open, chat:message.chat_id, key:'feishu-'+digest(appId,tenant,message.message_id) };
}

export function normalize(message) {
  let data;
  try { data = JSON.parse(message.content); } catch { return; }
  if (!data || typeof data !== 'object') return;
  const files = [];
  let unsupported = false;
  function resource(node, type) {
    const key = type === 'image' ? node.image_key : node.file_key;
    if (!/^[\w-]+$/.test(string(key))) { unsupported = true; return ''; }
    const name = clean(string(node.file_name).split(/[/\\]/).pop()) || tHost(type === 'image' ? 'im.feishuImage' : 'im.feishuFile');
    files.push({key, type, name});
    return '';
  }
  function element(n) {
    if (!n) return '';
    switch(n.tag) {
      case 'a': return n.text && n.href ? '['+n.text+']('+n.href+')' : string(n.href || n.text);
      case 'at': return '@'+(string(n.user_name) || tHost('im.defaultUser'));
      case 'emotion': return ':'+string(n.emoji_type)+':';
      case 'img': return resource(n,'image');
      case 'file': return resource(n,'file');
      case 'hr': return '—';
      default:
        if (!n.text) unsupported = true;
        return string(n.text);
    }
  }
  let content = '';
  switch(message.message_type) {
    case 'text': content = string(data.text); break;
    case 'post': {
      const post = [data,data.zh_cn,...Object.values(data)].find(block=>Array.isArray(block?.content));
      if (!post) return;
      content = [string(post.title), ...post.content.filter(Array.isArray).map(row=>row.map(element).join('').trim())]
        .filter(Boolean).join('\n');
      break;
    }
    case 'image': case 'file': resource(data,message.message_type); break;
    default: return;
  }
  for (const m of Array.isArray(message.mentions) ? message.mentions : []) {
    if (string(m?.key)) content = content.replaceAll(m.key,()=> '@'+(string(m.name)||tHost('im.defaultUser')));
  }
  return {content:clean(content).trim(), files, unsupported};
}

// Keep Unicode scalars intact, including when a boundary falls inside an emoji.
export function split(text, limit = 12000) {
  const parts = [];
  let chunk = '', size = 0;
  for (const c of text) {
    const bytes = Buffer.byteLength(c);
    if (size + bytes > limit) { parts.push(chunk); chunk = ''; size = 0; }
    chunk += c;
    size += bytes;
  }
  if (chunk) parts.push(chunk);
  return parts;
}

// Pairing commands belong only to the local binding flow, including if pasted
// in a different channel. Never hand them to the Office/attachment pipeline.
export const containsPairingCode = value => typeof value === 'string' && /(?:FS|SL|TG)-[0-9a-f]{10}/i.test(value);

export function privateMessage(platform,account,event) {
  if (platform === 'feishu') {
    const who = admit(account,event);
    if (!who) return;
    const msg = event.message;
    return {who,id:msg.message_id,createdAt:Number(msg.create_time),payload:normalize(msg),canPair:msg.message_type==='text'};
  }
  const {tenant,open,chat,id,createdAt,files,content,unsupported,messageId} = event;
  if (![tenant,open,chat,id].every(v=>typeof v==='string' && v.trim()) ||
      !Array.isArray(files) || typeof content !== 'string' || files.some(f=>!string(f?.name))) return;
  const order = Number(messageId ?? id);
  const who = {tenant,open,chat,key:platform+'-'+digest(platform,account,id)};
  if (platform==='telegram' && Number.isSafeInteger(order)) who.order = order;
  return {who,id,createdAt,payload:{content:content.replaceAll('\0','').trim(),files,unsupported},
    canPair:!files.length && !unsupported};
}

export function afterBinding(platform,c,who,createdAt) {
  if (who.open!==c.user.open || who.tenant!==c.user.tenant || who.chat!==c.user.chat) return false;
  if (platform!=='telegram') return createdAt>=c.since;
  // Telegram dates are truncated to whole seconds. Use DM message order for ties.
  const second = Math.floor(c.since/1000)*1000;
  return createdAt>second || (createdAt===second && who.order>c.user.order);
}
