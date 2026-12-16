/** Exercise the compiled ApeMind model routes through DSH's actual LLM runtime and pi-ai streaming adapter. */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(process.argv[2] ?? 'work/dsh-desktop')
const temp = await mkdtemp(join(tmpdir(), 'apemind-model-integration-'))
const stateFile = join(temp, 'state.json')
const callsFile = join(temp, 'calls.jsonl')
const binary = join(temp, 'apemind')
const original = process.env.APEMIND_CLI_BIN
const KEY = 'a'.repeat(64)
const release = join(temp, 'release-list')
const rejections = []
const onRejection = error => { rejections.push(error) }
process.on('unhandledRejection', onRejection)
let ctx
try {
  const state = { account: 'account-a', workspace: 'team-a', scope: 'profile model.read model.invoke', loggedIn: true, empty: false }
  const save = () => writeFile(stateFile, JSON.stringify(state))
  await save()
  await writeFile(binary, `#!${process.execPath}
import fs from 'node:fs'; import http from 'node:http';
const args=process.argv.slice(2), state=JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)},'utf8'));
const option=name=>args.includes(name)?args[args.indexOf(name)+1]:undefined;
const log=entry=>fs.appendFileSync(${JSON.stringify(callsFile)},JSON.stringify(entry)+'\\n');
const emit=(type,data)=>console.log(JSON.stringify({type,data}));
const workspaces=[{id:'team-a',name:'Team A',type:'organization',status:'active'},{id:'team-b',name:'Team B',type:'organization',status:'active'},{id:'gone',name:'Gone',type:'organization',status:'suspended'}];
const account={id:state.account,kind:'oauth',server:'https://apemind.test',user_id:'user-'+state.account,username:state.account,
  workspace_id:state.workspace,workspaces,scope:state.scope,verified_at:'2026-12-16T00:00:00Z'};
if(args[0]==='auth'&&args[1]==='status') emit('result',state.loggedIn?{logged_in:true,account,credential_available:true}:{logged_in:false,account:null});
else if(args[0]==='model'&&args[1]==='list'){
  log({command:'list',account:option('--account'),workspace:option('--workspace')});
  if(state.holdList) while(!fs.existsSync(${JSON.stringify(release)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);
  if(state.nullItems){emit('result',{items:null});process.exit(0);}
  emit('result',{items:state.empty?[]:[{id:'mdl-'+option('--workspace'),name:'Shared model',source:{kind:'public',id:'public',name:'ApeMind'},context_window:32768,max_output_tokens:4096,supports_vision:false,supports_tool_calling:true}]});
} else if(args[0]==='model'&&args[1]==='serve'){
 const pinned={account:option('--account'),workspace:option('--workspace')};
 log({command:'serve',...pinned,pid:process.pid});
 const server=http.createServer((req,res)=>{
  let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
   if(req.headers.authorization!=='Bearer ${KEY}'||req.url!=='/v1/chat/completions'){res.writeHead(401);res.end();return;}
   const request=JSON.parse(body);
   log({command:'chat',...pinned,model:request.model});
   res.writeHead(200,{'Content-Type':'text/event-stream'});
   const events=[
    {choices:[{delta:{role:'assistant',content:''},index:0,finish_reason:null}]},
    {choices:[{delta:{content:'ok'},index:0,finish_reason:null}]},
    {choices:[{delta:{},index:0,finish_reason:'stop'}],usage:{prompt_tokens:3,completion_tokens:1}}
   ];
   for(const event of events) res.write('data: '+JSON.stringify(event)+'\\n\\n');
   res.end('data: [DONE]\\n\\n');
  });
 });
 server.listen(0,'127.0.0.1',()=>emit('model_ready',{account_id:pinned.account,base_url:'http://127.0.0.1:'+server.address().port+'/v1',api_key:'${KEY}',protocol:'openai-completions'}));
 process.stdin.resume();process.stdin.on('end',()=>{server.closeAllConnections();server.close(()=>process.exit(0));});
} else process.exit(2);
`, { mode: 0o700 })
  process.env.APEMIND_CLI_BIN = binary
  const load = path => import(pathToFileURL(join(root, path)).href)
  const { Context } = await load('vendor/cordis/lib/index.js')
  const { default: LlmRuntime, BlockAssembler, createUserMessage } = await load('packages/llm/llm/lib/index.js')
  const { ApeMindModels } = await load('packages/credentials/apemind-login/lib/index.js')
  ctx = new Context()
  await ctx.plugin(LlmRuntime)
  const first = await ctx.plugin(ApeMindModels)
  const models = ctx.apemindModels
  const calls = async () => (await readFile(callsFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  async function chat(provider, model) {
    const result = new BlockAssembler()
    for await (const chunk of ctx.llm.stream({
      provider, model, messages: [createUserMessage({
        content: [{ type: 'text', text: 'synthetic integration test' }],
        source: { kind: 'user' },
      })],
    })) result.push(chunk)
    assert.equal(result.finish.kind, 'stop', JSON.stringify(result.finish))
  }

  await models.refresh(true)
  assert.deepEqual(models.state(), { state: 'ready', count: 1 })
  const providers = ctx.llm.listProviders()
  assert.deepEqual(providers.map(provider => [provider.id, provider.name]), [['apemind-account-a-team-a', 'ApeMind · Team A']])
  assert.deepEqual((await ctx.llm.listModels('apemind-account-a-team-a')).map(model => model.id), ['mdl-team-a'])
  await chat('apemind-account-a-team-a', 'mdl-team-a')

  // Switching the CLI workspace replaces the route with one pinned to the new workspace.
  state.workspace = 'team-b'; await save()
  await models.refresh(true)
  assert.deepEqual(ctx.llm.listProviders().map(provider => [provider.id, provider.name]), [['apemind-account-a-team-b', 'ApeMind · Team B']])
  await chat('apemind-account-a-team-b', 'mdl-team-b')

  // Without a current workspace, every usable workspace gets its own group and bridge.
  state.workspace = ''; await save()
  await models.refresh(true)
  assert.deepEqual(ctx.llm.listProviders().map(provider => provider.id).sort(), ['apemind-account-a-team-a', 'apemind-account-a-team-b'])
  assert.deepEqual(models.state(), { state: 'ready', count: 2 })
  await chat('apemind-account-a-team-a', 'mdl-team-a')
  const chats = (await calls()).filter(call => call.command === 'chat')
  assert.deepEqual(chats.map(call => [call.account, call.workspace, call.model]),
    [['account-a', 'team-a', 'mdl-team-a'], ['account-a', 'team-b', 'mdl-team-b'], ['account-a', 'team-a', 'mdl-team-a']])
  assert.ok((await calls()).filter(call => call.command !== 'chat').every(call => call.account === 'account-a' && call.workspace))
  assert.ok(!JSON.stringify(models.state()).includes(KEY))

  // A bridge that exits while a forced refresh lists its catalog is replaced, not re-published as a dead route.
  state.workspace = 'team-a'; state.holdList = true; await save()
  const serving = (await calls()).filter(call => call.command === 'serve' && call.workspace === 'team-a').at(-1)
  const listed = async () => (await calls()).filter(call => call.command === 'list').length
  const before = await listed()
  const forced = models.refresh(true)
  while (await listed() === before) await new Promise(r => setTimeout(r, 20))
  process.kill(serving.pid, 'SIGKILL')
  await new Promise(r => setTimeout(r, 200))
  await writeFile(release, '')
  await forced
  state.holdList = false; await save()
  const replaced = (await calls()).filter(call => call.command === 'serve' && call.workspace === 'team-a').at(-1)
  assert.notEqual(replaced.pid, serving.pid)
  await chat('apemind-account-a-team-a', 'mdl-team-a')

  // A malformed catalog withdraws the routes instead of rejecting into a fire-and-forget caller (fatal in the Host).
  state.nullItems = true; await save()
  await models.refresh(true)
  assert.equal(models.state().state, 'unavailable')
  assert.deepEqual(ctx.llm.listProviders(), [])
  await new Promise(r => setTimeout(r, 50))
  assert.deepEqual(rejections, [])
  state.nullItems = false; await save()

  // A login without the model grant offers no models and asks for re-authorization.
  state.scope = 'profile model.read'; await save()
  await models.refresh(true)
  assert.deepEqual(ctx.llm.listProviders(), [])
  assert.equal(models.state().state, 'authorization_required')

  state.scope = 'profile model.read model.invoke'; state.workspace = 'team-a'; state.empty = true; await save()
  await models.refresh(true)
  assert.deepEqual(ctx.llm.listProviders(), [])
  assert.equal(models.state().state, 'empty')

  // Switching accounts replaces the route; signing out withdraws it.
  state.empty = false; state.account = 'account-b'; await save()
  await models.refresh(true)
  assert.deepEqual(ctx.llm.listProviders().map(provider => provider.id), ['apemind-account-b-team-a'])
  state.loggedIn = false; await save()
  await models.refresh(true)
  assert.deepEqual(ctx.llm.listProviders(), [])
  assert.equal(models.state().state, 'signed_out')

  // A missing CLI leaves other model routes untouched and reports unavailability.
  await first.dispose()
  process.env.APEMIND_CLI_BIN = join(temp, 'missing-apemind')
  await ctx.plugin(ApeMindModels)
  await ctx.apemindModels.refresh(true)
  assert.equal(ctx.apemindModels.state().state, 'unavailable')
  assert.deepEqual(ctx.llm.listProviders(), [])
  console.log('PASS: compiled DSH adapter streams through the Host-owned CLI bridge pinned to the current account and each offered workspace, and withdraws routes on missing grants, empty catalogs, account switches, sign-out, and a missing CLI.')
} finally {
  process.off('unhandledRejection', onRejection)
  await ctx?.fiber.dispose()
  if (original === undefined) delete process.env.APEMIND_CLI_BIN
  else process.env.APEMIND_CLI_BIN = original
  await rm(temp, { recursive: true, force: true })
}
