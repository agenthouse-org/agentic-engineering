'use strict';

// Versioned engineering-event contract. No project policy is embedded here.
const path = require('node:path');
const fs = require('node:fs');

function normalize(vendor, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid hook payload');
  const name = raw.hook_event_name || raw.event || raw.eventName;
  const events = {SessionStart:'session',PreToolUse:'before-command',PostToolUse:'after-edit',beforeShellExecution:'before-command',afterFileEdit:'after-edit'};
  const event = events[name] || name;
  if (!['session','before-command','after-edit'].includes(event)) throw Error('Unsupported hook event');
  return {vendor,event,tool:raw.tool_name || raw.toolName,command:raw.tool_input?.command || raw.command,
    file:raw.tool_input?.file_path || raw.tool_input?.path || raw.file_path || raw.path || raw.file,cwd:raw.cwd};
}
function maskQuotedHeredocBodies(command) {
  const lines=command.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g)?.filter(Boolean) || [];
  const pending=[];
  const output=[];
  const declaration=/<<-?\s*(?:(['"])([^\r\n]*?)\1|([^\s;|&]+))/g;
  for(const line of lines) {
    if(pending.length) {
      const here=pending[0];
      const content=line.replace(/\r?\n$/, '').replace(/\r$/, '');
      const candidate=here.stripTabs ? content.replace(/^\t+/, '') : content;
      if(candidate===here.delimiter) pending.shift();
      output.push(here.quoted ? line.replace(/[^\r\n]/g,' ') : line);
      continue;
    }
    output.push(line);
    declaration.lastIndex=0;
    let match;
    while((match=declaration.exec(line))) pending.push({delimiter:match[2] ?? match[3],quoted:Boolean(match[1]),stripTabs:line.slice(match.index,match.index+3)==='<<-'});
  }
  return output.join('');
}
function hasDynamicExpansion(command) {
  let single=false,double=false,escaped=false;
  for(let i=0;i<command.length;i++) {
    const char=command[i];
    if(escaped) {escaped=false;continue;}
    if(char==='\\' && !single) {escaped=true;continue;}
    if(char==="'" && !double) {single=!single;continue;}
    if(char==='"' && !single) {double=!double;continue;}
    if(single) continue;
    if(char==='`' || (char==='$' && (command[i+1]==='(' || command[i+1]==='{'))) return true;
  }
  return false;
}
// Read-only defaults for hooks.dynamicShell.mode "allow-readonly". Each entry is a word prefix of a pipeline segment.
const READ_ONLY_COMMANDS=['pwd','whoami','id','date','basename','dirname','realpath','readlink','which','stat','du',
  'ls','cat','head','tail','wc','cut','tr','sort','seq','echo','printf','grep','egrep','fgrep','jq','find',
  'git rev-parse','git ls-files','git log','git diff','git show','git status','git merge-base','git describe','git rev-list',
  'git cat-file','git branch --show-current','git config --get','git remote get-url'];
// Options that make an otherwise read-only command write files or run programs.
const UNSAFE_OPTIONS={find:/^-(?:exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)$/,git:/^--(?:output|ext-diff)(?:=|$)/,
  date:/^(?:-s|--set)(?:=|$)/,sort:/^(?:-o|--output|--compress-program)(?:=|$)|^-[A-Za-z]*o/};
const HINT=' Configure hooks.dynamicShell.mode (ask, allow-readonly, host, deny) in .agenthouse/config.json; see docs/hooks.md.';
function closing(command,start,open,close) {
  let depth=1,single=false,double=false,escaped=false;
  for(let i=start;i<command.length;i++) {
    const char=command[i];
    if(escaped) {escaped=false;continue;}
    if(char==='\\' && !single) {escaped=true;continue;}
    if(char==="'" && !double) {single=!single;continue;}
    if(char==='"' && !single) {double=!double;continue;}
    if(single || double) continue;
    if(char===open) depth++;
    if(char===close && --depth===0) return i;
  }
  return -1;
}
// Lists the expansions outside single quotes with their positions, or returns null when the command cannot be split reliably.
function dynamicExpansions(command) {
  const found=[];
  let single=false,double=false,escaped=false;
  for(let i=0;i<command.length;i++) {
    const char=command[i];
    if(escaped) {escaped=false;continue;}
    if(char==='\\' && !single) {escaped=true;continue;}
    if(char==="'" && !double) {single=!single;continue;}
    if(char==='"' && !single) {double=!double;continue;}
    if(single) continue;
    if(char==='`') {
      let end=i+1;
      while(end<command.length && command[end]!=='`') end+=command[end]==='\\'?2:1;
      if(end>=command.length) return null;
      found.push({kind:'command',body:command.slice(i+1,end),start:i,end});i=end;continue;
    }
    if(char!=='$') continue;
    if(command[i+1]==='(') {
      if(command[i+2]==='(') return null;
      const end=closing(command,i+2,'(',')');
      if(end<0) return null;
      found.push({kind:'command',body:command.slice(i+2,end),start:i,end});i=end;continue;
    }
    if(command[i+1]==='{') {
      const end=command.indexOf('}',i+2);
      if(end<0) return null;
      found.push({kind:'parameter',body:command.slice(i+2,end),start:i,end});i=end;
    }
  }
  return found;
}
// Parameter forms that only read or transform values. Subscripts and offsets other than literals are excluded
// because bash evaluates them arithmetically, which can run substitutions stored in variables.
const NAME='(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?$!-])';
const WORD='(?:[^$`]|\\$[A-Za-z_][A-Za-z0-9_]*)*';
const PARAMETER=new RegExp(`^(?:#|!)?${NAME}(?:\\[(?:[0-9]+|@|\\*)\\])?(?:[@*]|(?::?[-=+?]|##?|%%?|/[/#%]?|\\^\\^?|,,?)${WORD}|:\\s*-?[0-9]+(?::\\s*-?[0-9]+)?|@[QEPAaUuLK])?$`);
const SIMPLE_VARIABLE=/\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@#?*!$-])/g;
function readOnlySegment(segment,allowed) {
  if(/^\s*[A-Za-z_][A-Za-z0-9_]*=/.test(segment)) return false;
  let words=tokens(segment);
  if(words[0]==='git' && words[1]==='-C' && words.length>2) words=['git',...words.slice(3)];
  const unsafe=UNSAFE_OPTIONS[words[0]];
  if(unsafe && words.slice(1).some(w=>unsafe.test(w))) return false;
  return allowed.some(entry=>{const prefix=entry.trim().split(/\s+/);return prefix.every((w,i)=>words[i]===w);});
}
function readOnlyExpansion(expansion,allowed,depth=0) {
  if(expansion.kind==='parameter') return PARAMETER.test(expansion.body);
  if(depth>3) return false;
  let body=expansion.body;
  // Nested substitutions must be read-only themselves; they then count as a single word.
  const nested=dynamicExpansions(body);
  if(!nested || !nested.every(e=>readOnlyExpansion(e,allowed,depth+1))) return false;
  for(const e of [...nested].reverse()) body=body.slice(0,e.start)+'X'.repeat(e.end-e.start+1)+body.slice(e.end+1);
  body=body.replace(SIMPLE_VARIABLE,m=>'X'.repeat(m.length));
  // Quoted text is data; blank it out (same length) to find the shell syntax around it.
  let bare=body.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g,m=>m[0]+'_'.repeat(m.length-2)+m[0]);
  const discard=/(?:^|\s)(?:[12]?>|&>)\s*\/dev\/null(?=\s|$)|(?:^|\s)2>&1(?=\s|$)/g;
  bare=bare.replace(discard,m=>' '.repeat(m.length));
  if(!bare.trim() || /[$`;&<>(){}\r\n]|\|\|/.test(bare)) return false;
  const plain=body.split('');
  for(const m of body.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g,m=>'_'.repeat(m.length)).matchAll(discard)) plain.fill(' ',m.index,m.index+m[0].length);
  const text=plain.join('');
  const segments=[];let from=0;
  for(let i=0;i<bare.length;i++) if(bare[i]==='|'){segments.push(text.slice(from,i));from=i+1;}
  segments.push(text.slice(from));
  return segments.every(s=>s.trim() && readOnlySegment(s,allowed));
}
function dynamicShellResult(command,settings) {
  const mode=settings.mode || 'ask';
  if(mode==='deny') return {status:'denied',reason:'Dynamic shell expansion is disabled by hooks.dynamicShell.mode; use literal paths or separate commands.'+HINT};
  if(mode==='host') return {status:'allowed',reason:'Dynamic shell review is delegated to host permissions by hooks.dynamicShell.mode'};
  if(mode==='allow-readonly') {
    const expansions=dynamicExpansions(command);
    const allowed=Array.isArray(settings.readOnly)?settings.readOnly:READ_ONLY_COMMANDS;
    if(expansions && expansions.every(e=>readOnlyExpansion(e,allowed))) return {status:'allowed',reason:'Dynamic shell expansion matched the read-only allowlist; host permissions still apply'};
  }
  return {status:'review-required',reason:'Dynamic shell expansion needs host permission review; the engineering matcher cannot determine the expanded command.'+HINT};
}
function tokens(command) {
  if (typeof command !== 'string') throw Error('Missing command');
  // Ignore literal examples in quoted heredocs, but keep unquoted heredocs dynamic.
  // Dynamic syntax is reviewed by the host; it is not itself a policy violation.
  const parts=command.match(/"(?:\\.|[^"\\])*"|'[^']*'|&&|\|\||[;|&\r\n]|[^\s;|&\r\n]+/g) || [];
  return parts.map(t=>t.replace(/^(['"])(.*)\1$/,'$2'));
}
function guard(command, policy, branch) {
  let words;
  try {words=tokens(command);} catch(e) {return {status:'denied',reason:e.message};}
  const protectedBranches=policy.protectedBranches || [];
  for(let i=0;i<words.length;i++) {
    if (!/(^|[\\/])git(?:\.exe)?$/i.test(words[i]))continue;
    const end=words.findIndex((t,j)=>j>i && [';','&&','||','|','&','\r','\n'].includes(t)),segment=words.slice(i+1,end<0?undefined:end);
    if(policy.blockNoVerify!==false && (segment.includes('--no-verify') || (segment.includes('commit')&&segment.includes('-n'))))return {status:'denied',reason:'Repository verification bypass is disabled'};
    if(segment.includes('push')) {
      const push=segment.slice(segment.indexOf('push')+1);
      const force=push.some(t=>/^--force(?:=|-with-lease|-if-includes|$)/.test(t)||/^-[A-Za-z]*f/.test(t)||t.startsWith('+'));
      if(force && protectedBranches.length) {
        const refs=push.filter(t=>!t.startsWith('-'));
        const target=refs.length>1?refs.slice(1).map(t=>t.replace(/^\+/,'').split(':').at(-1).replace(/^refs\/heads\//,'')):[branch];
        if(segment.includes('-C') || segment.includes('--git-dir') || push.includes('--all') || push.includes('--mirror') || target.some(t=>!t || t==='HEAD' || t.includes('*') || /[$`]/.test(t) || protectedBranches.includes(t)))return {status:'denied',reason:'Force push may rewrite a protected branch'};
      }
    }
  }
  const masked=maskQuotedHeredocBodies(command);
  if (hasDynamicExpansion(masked)) return dynamicShellResult(masked,policy.dynamicShell || {});
  return {status:'allowed',reason:'No configured command restriction matched'};
}
async function handle(event, policy, context) {
  if(event.event==='session')return {status:'allowed',message:context.enrolled?`agenthouse active. Stacks: ${(context.stacks || []).join(', ') || 'unspecified'}. Read .agenthouse/agent-commands.md. Standards: ${(context.standards || []).join('; ') || 'use project policy'}.`:'Use ah-onboard to configure this repository before relying on engineering gates.'};
  if(event.event==='before-command') {
    if(!event.command && event.tool && !/bash|shell|exec/i.test(event.tool))return {status:'allowed'};
    return guard(event.command,policy,context.branch);
  }
  if(!event.file)return {status:'allowed'};
  const root=path.resolve(context.root),file=path.resolve(root,event.file),relative=path.relative(root,file);
  if(relative.startsWith('..')||path.isAbsolute(relative))return {status:'allowed'};
  let current=root;
  for(const part of relative.split(path.sep)){current=path.join(current,part);if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw Error('Symlink edit target is unsupported');}
  if(!fs.existsSync(file)||!fs.statSync(file).isFile())return {status:'allowed'};
  if(relative.split(path.sep).some(p=>['.git','node_modules','vendor'].includes(p)))return {status:'allowed'};
  const checks=[];
  for(const check of policy.checks || []) {
    if(!Array.isArray(check.extensions)||!check.extensions.includes(path.extname(file)))continue;
    if(check.available && !fs.existsSync(path.resolve(root,check.available)))continue;
    if(typeof check.executable!=='string'||!Array.isArray(check.args))throw Error('Invalid touched-file check');
    const result=await context.run(check.executable,check.args.map(a=>a==='{file}'?relative:a),{cwd:root,timeoutSeconds:check.timeoutSeconds || 45});
    checks.push({id:check.id,status:result.error?'error':result.code===0?'passed':'failed',...result});
  }
  return {status:checks.some(c=>c.status!=='passed')?'failed':'allowed',checks};
}
function render(vendor,event,result) {
  const message=result.message || result.reason || result.checks?.filter(c=>c.status!=='passed').map(c=>`${c.id}: ${c.error || c.stderr || c.stdout}`).join('\n') || '';
  if(vendor==='claude') {
    if(event==='before-command' && result.status==='allowed')return {exitCode:0,stdout:'{}'};
    if(event==='before-command')return {exitCode:0,stdout:JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:result.status==='review-required'?'ask':result.status==='allowed'?'allow':'deny',permissionDecisionReason:message}})};
    if(event==='after-edit'&&result.status!=='allowed')return {exitCode:2,stderr:message};
    return {exitCode:0,stdout:message};
  }
  if(vendor==='ci')return {exitCode:result.status==='allowed'?0:result.status==='error'?2:result.status==='review-required'?3:1,stdout:JSON.stringify(result)};
  if(vendor==='cursor')return {exitCode:0,stdout:JSON.stringify({continue:result.status==='allowed'||result.status==='review-required',permission:result.status==='review-required'?'ask':result.status==='allowed'?'allow':'deny',user_message:message,agent_message:message})};
  throw Error('Unsupported engineering hook vendor');
}
module.exports={contractVersion:1,normalize,guard,handle,render};
