import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

/** P5-2 在 verify-java-assets 的同一个 CDP 会话中继续。分别对辅助目录和地层文件注入一次故障。 */
export async function verifyResources({ evaluate: ev, poll, send, savePageShot: shot, check, network, auth, api, page }) {
    const stats = {}
    const click = selector => ev(`document.querySelector(${JSON.stringify(selector)}).click()`)
    const get = async url => (await (await fetch(url, { headers: auth })).json()).data
    const viewport = (width,height) => send('Emulation.setDeviceMetricsOverride',{ width,height,deviceScaleFactor:1,mobile:false })
    const boot = async () => {
        await poll('typeof window.__geomine === "object" && __geomine.info().models.length === 8')
        await ev(`(async () => {
            window.h = __geomine.handles
            window.tree = (await import('/src/stores/resourceStore.ts')).useResourceStore()
            window.pref = (await import('/src/stores/visualPreferencesStore.ts')).useVisualPreferencesStore()
            window.rootOf = id => h.modelManager.getModel(id)?.object
            window.row = (kind,i=0) => tree.rows[kind][i]
            window.base = () => rootOf(row('stratum').id)
            window.mesh = root => root.getObjectByProperty('isMesh',true)
            window.style = change => pref.changeStyle('stratum',row('stratum').key,change)
            window.group = (kind,action) => tree.group(kind,action)
            window.mode = value => style({ mode:value, edges:['Feature Edges','Surface With Edges'].includes(value), wireframe:value==='Wireframe' })
            window.frameRate = () => new Promise(resolve => {
                let count=0
                let start=performance.now()
                const frame = () => {
                    if (count===0) start=performance.now()
                    const ms=performance.now()-start
                    if (++count>=4 && ms>1100) resolve(Number((1000*(count-1)/ms).toFixed(2)))
                    else requestAnimationFrame(frame)
                }
                requestAnimationFrame(frame)
            })
        })()`)
    }
    await ev(`[...document.querySelectorAll('.module-rail button')].find(b=>b.textContent.includes('模型')).click()`)
    await poll("document.querySelector('[data-quick]') != null")
    await click('[data-quick]')
    await boot()
    await sleep(550)
    await shot('01-strata-1920')
    await viewport(1280,800)
    await sleep(450)
    await shot('02-strata-1280')
    check('1280×800 资源与检查器无横向滚动',await ev(`['.groups','.inspector-panel','html'].every(s=>{const n=document.querySelector(s);return n.scrollWidth<=n.clientWidth+1})`))
    const nativeHoles = await get(api+'/boreholes')
    const holes = await get(api+'/boreholes?scope=RESOURCE')
    const source = await get(api.replace(/versions\/7$/, 'versions/8')+'/boreholes')
    const segments = entries => entries.flatMap(h => h.segments)
    const matched = nativeHoles.filter(h => holes.some(s => s.code === h.code &&
        s.xM === h.xM && s.yM === h.yM && s.collarZM === h.collarZM))
    // 工作台全量口径：V9 审计日志 182 孔 / 3268 段（3264 正厚）；
    // 冻结接口默认仍是版本 7 原生快照 12 孔 / 268 段，两者分开断言。
    const sourceCollarsMatch = holes.length === 182 && source.length === 182 &&
        holes.every(h => source.some(s => s.code === h.code && s.xM === h.xM && s.yM === h.yM
            && s.collarZM === h.collarZM))
    stats.catalog = { nativeHoles: [nativeHoles.length, segments(nativeHoles).length],
        frozenSource: [source.length, segments(source).length],
        resources: [holes.length, segments(holes).length], sourceVersion: holes[0].modelVersionId,
        commonCollars: matched.length, positive: segments(holes).filter(s => s.thicknessM>0).length }
    check('冻结默认仍为 12 孔、268 段', nativeHoles.length===12 && segments(nativeHoles).length===268)
    check('工作台全量参考建模源 182 孔口 XYZ 一致，冻结源 12 孔无差异',
        matched.length===12 && sourceCollarsMatch && stats.catalog.sourceVersion==='8',
        JSON.stringify(stats.catalog))
    check('无 traceId 的 502 提示检查服务与代理', await ev(`import('/src/api/errors.ts').then(({ApiError})=>{
        const error = new ApiError({status:502,detail:'Bad Gateway'})
        return error.message.includes('代理') && !error.message.includes('traceId')
    })`))
    await click('[data-kind=borehole] header button')
    await poll('tree.rows.borehole?.length === 182')
    check('展示来源和 3268 层段明示', await ev(`document.querySelector('[data-hole-source]')?.textContent.includes('3268')`))
    check('目录与 Java 182 孔顺序和稳定键一致', holes.length === 182 && segments(holes).length===3268 &&
        JSON.stringify(holes.map(h=>h.code)) === JSON.stringify(await ev('tree.rows.borehole.map(x=>x.code)')))
    await click('[data-kind=borehole] .resource-row [data-load]')
    await poll('h.modelManager.getModelsByType("borehole").length===1')
    await click('[data-kind=borehole] .resource-row .name')
    check('单孔选中与属性一致',await ev("h.store.selectedObject.id===row('borehole').id && h.store.selectedObject.data.layerCount>0"))
    const hole = holes[0], layers=hole.segments.filter(s=>s.thicknessM>0)
    const sample = stats.sample = await ev(`(() => {
        const obj=rootOf(row('borehole').id), col=obj.getObjectByName('borehole_layers')
        const m=obj.matrix.clone(), c=col.material.color.clone()
        return { position:obj.position.toArray(), origin:{...h.store.coordinateOrigin}, segments:Array.from({length:col.count},(_,i)=>{
            col.getMatrixAt(i,m); col.getColorAt(i,c)
            return [m.elements[14],m.elements[10],'#'+c.getHexString()]
        }) }
    })()`)
    const near = (a,b) => Math.abs(a-b)<0.001
    check('孔口 X Y Z 使用工程原点和 20×', near(sample.position[0],hole.xM-sample.origin.x) &&
        near(sample.position[1],hole.yM-sample.origin.y) &&
        near(sample.position[2],((hole.surfaceZM ?? hole.collarZM)-sample.origin.z)*20),hole.code)
    check('负深度、厚度和各段颜色',layers.length===sample.segments.length && layers.every((seg,i)=>
        near(-seg.topDepthM*20,sample.segments[i][0]) && near(seg.thicknessM*20,sample.segments[i][1]) &&
        (seg.colorHex || ['#e8d7a4','#8f7a63'][i]).toLowerCase()===sample.segments[i][2]),layers.length+' 段')
    // 通过真实画布射线选孔。其余对象暂隐藏，视点对准孔口标记中心。
    await ev(`pref.changeStyle('stratum',undefined,{visible:false}); tree.select(undefined,'borehole')
        const target=rootOf(row('borehole').id).getWorldPosition(base().position.clone()).toArray()
        __geomine.setView({target,azimuth:70,elevation:15,distanceFactor:0.26})`)
    await sleep(400)
    const center=await ev(`(()=>{const rect=document.querySelector('.scene-canvas canvas').getBoundingClientRect()
        return {x:rect.left+rect.width/2,y:rect.top+rect.height/2}})()`)
    for (const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,...center,button:'left',clickCount:1})
    check('三维拾取孔口反选资源树',await poll(`tree.target===row('borehole').key && h.store.selectedObject?.id===row('borehole').id`,{timeout:2500}))
    await ev(`__geomine.fitView(1); pref.setRepresentation({ quickLoad:['borehole'] })`)
    await click('[data-quick]')
    check('全孔一键补齐到 182 个', await poll('h.modelManager.getModelsByType("borehole").length===182',{timeout:30000}))
    const drawn = await ev(`tree.rows.borehole.map(r => {
        const obj = rootOf(r.id)
        return { code:r.code, position:obj.position.toArray(), layers:r.hole.layers.length,
            count:obj.getObjectByName('borehole_layers').count }
    })`)
    check('全部 182 孔工程坐标、3268 层段与 3264 个正厚实例', drawn.length === 182 &&
        drawn.reduce((sum,row)=>sum+row.count,0)===3264 && drawn.every((d,i)=>{
            const h=holes[i]
            return d.code===h.code && near(d.position[0],h.xM-sample.origin.x) &&
                near(d.position[1],h.yM-sample.origin.y) &&
                near(d.position[2],((h.surfaceZM ?? h.collarZM)-sample.origin.z)*20) &&
                h.segments.length===d.layers && h.segments.filter(s=>s.thicknessM>0).length===d.count
        }), JSON.stringify({ drawn: drawn.length, instances: drawn.reduce((sum,row)=>sum+row.count,0) }))
    await ev(`document.querySelector('[data-kind=borehole]').scrollIntoView({block:'start'})`)
    await sleep(250)
    await shot('02b-all-holes')
    await ev(`pref.changeStyle('borehole',row('borehole').key,{color:'#abcd00'})`)
    check('钻孔覆盖不污染相邻孔',await ev(`mesh(rootOf(row('borehole').id)).instanceColor===null && !!mesh(rootOf(row('borehole',1).id)).instanceColor`))
    await ev(`pref.changeStyle('borehole',row('borehole').key)`)
    check('钻孔重置恢复分层',await ev(`!!mesh(rootOf(row('borehole').id)).instanceColor`))
    // 仅首次目录请求模拟上游离线。重试返回真实 5185 数据，保留所有已加载对象。
    await click('[data-kind=borehole] header button')
    await ev(`(() => {
        const original = window.fetch
        window.fetch = (url, options) => {
            if (!String(url).endsWith('/auxiliary-models')) return original(url, options)
            window.fetch = original
            return Promise.resolve(new Response(null, {status:502,statusText:'Bad Gateway'}))
        }
    })()`)
    await click('[data-kind=roadway] header button')
    check('目录 502 明示代理异常，旧模型保留',await poll(`tree.errors.roadway?.includes('代理') &&
        !tree.errors.roadway.includes('traceId') && h.modelManager.getAllModels().length===190`))
    await ev(`document.querySelector('[data-kind=roadway]').scrollIntoView({block:'center'})`)
    await shot('02c-gateway-retry')
    await click('[data-kind=roadway] p.error button')
    check('单次重试恢复两组目录', await poll('tree.rows.roadway?.length===1 && tree.rows.workingFace?.length===1 && !tree.errors.roadway') &&
        network.traffic.filter(t => t.url.endsWith('/auxiliary-models')).length===1)
    await ev(`pref.setRepresentation({quickLoad:['roadway','workingFace']})`)
    await click('[data-quick]')
    check('巷道与工作面一键加载',await poll('h.modelManager.getAllModels().length===192'))
    stats.auxiliary = await ev(`['roadway','workingFace'].map(k=>{
        const obj=rootOf(row(k).id), node=mesh(obj)
        return {k, scale:obj.scale.z, offset:obj.position.z, shift:node.matrix.elements[14]}
    })`)
    check('两组节点原位配准，无额外偏移',stats.auxiliary.every(x=>x.scale===20 && x.offset===0 && Math.abs(x.shift-0.321506)<1e-6),JSON.stringify(stats.auxiliary))
    await ev(`pref.changeStyle('stratum',undefined,{visible:false});tree.select(row('roadway'))
        document.querySelector('[data-kind=workingFace]').scrollIntoView({block:'end'})
        __geomine.setView({ target:[0,0,0], azimuth:55, elevation:37, distanceFactor:0.68 })`)
    await sleep(500)
    await shot('03-auxiliary-holes')
    for (const kind of ['borehole','roadway','workingFace']) {
        const item = `row('${kind}')`
        await ev(`pref.changeStyle('${kind}',${item}.key,{visible:false});pref.changeStyle('${kind}',undefined,{visible:false})`)
        check(kind+' 组隐',await ev(`tree.rows.${kind}.every(r=>!rootOf(r.id).visible)`))
        await ev(`pref.changeStyle('${kind}',undefined,{visible:true})`)
        check(kind+' 组显覆盖单项隐藏',await ev(`tree.rows.${kind}.every(r=>rootOf(r.id).visible)`))
        // 全局显隐生效后，再次单项隐藏仍只覆盖该对象。
        await ev(`pref.changeStyle('${kind}',${item}.key,{visible:false})`)
        check(kind+' 全局后单项隐藏仅目标',await ev(`!rootOf(${item}.id).visible && tree.rows.${kind}.slice(1).every(r=>rootOf(r.id).visible)`))
        await ev(`tree.unload(${item});tree.load(${item});tree.load(${item})`)
        check(kind+' 单项卸载重载和去重',await poll(`tree.status(${item}).loaded && !rootOf(${item}.id).visible`))
        await ev(`group('${kind}','reload')`)
        check(kind+' 组重载',await poll(`tree.rows.${kind}.every(r=>tree.status(r).loaded)`))
        await ev(`group('${kind}','unload')`)
        check(kind+' 组卸载',await ev(`tree.rows.${kind}.every(r=>!rootOf(r.id))`))
    }
    await ev("pref.setRepresentation({quickLoad:['combined']})")
    await click('[data-quick]')
    check('合并浏览只保留同版八对象表面', await poll(`h.modelManager.getAllModels().length===1 && rootOf('stratum:@combined')?.children.length===8`))
    stats.parts = await ev(`rootOf('stratum:@combined').children.map(c=>mesh(c).name)`)
    check('合并模型编码与正式层序一致', await ev(`tree.rows.stratum.every((r,i)=>mesh(rootOf(tree.combined.id).children[i]).name===r.code)`))
    await shot('04-combined')
    await ev(`pref.setRepresentation({});tree.select(row('stratum'));group('stratum')`)
    await poll('h.modelManager.getAllModels().length===8')
    await ev("pref.changeStyle('stratum',row('stratum').key,{visible:false}); pref.changeStyle('stratum',undefined,{visible:false})")
    check('地层组隐',await ev("tree.rows.stratum.every(r=>!rootOf(r.id).visible)"))
    await ev("pref.changeStyle('stratum',undefined,{visible:true})")
    check('地层组显覆盖单项隐藏',await ev("tree.rows.stratum.every(r=>rootOf(r.id).visible)"))
    await ev("pref.changeStyle('stratum',row('stratum').key,{visible:false})")
    check('全局后单项隐藏仅目标',await ev("!base().visible && tree.rows.stratum.slice(1).every(r=>rootOf(r.id).visible)"))
    await ev("pref.setRepresentation({});group('stratum','reload')")
    check('地层组重载',await poll('h.modelManager.getAllModels().length===8'))
    const original = await ev("mesh(rootOf(row('stratum',1).id)).material.color.getHexString()")
    await ev(`pref.changeStyle('stratum',undefined,{opacity:0.8});style({color:'#12abef',opacity:0.5,wireframe:true,edges:true,clip:false})`)
    check('对象颜色、线框和边缘独立，透明度乘积',await ev(`mesh(base()).material.color.getHexString()==='12abef' && mesh(base()).material.opacity===0.4 &&
        mesh(base()).material.wireframe && !!base().getObjectByName('feature-edges') &&
        mesh(rootOf(row('stratum',1).id)).material.color.getHexString()==='${original}' && mesh(rootOf(row('stratum',1).id)).material.opacity===0.8`))
    await ev("h.store.activateTool('clip')")
    check('剖切仅绑定参与材质，共用同一平面',await poll(`!mesh(base()).material.clippingPlanes?.length && mesh(rootOf(row('stratum',1).id)).material.clippingPlanes?.[0]?.equals(h.clipTool.getPlane()) && mesh(rootOf(row('stratum',1).id)).material.clippingPlanes[0]===mesh(rootOf(row('stratum',2).id)).material.clippingPlanes?.[0]`))
    await ev("h.store.activateTool(null); tree.load(row('stratum'),'shell')")
    check('闭合壳保留参数',await poll(`tree.status(row('stratum')).loaded && mesh(base()).material.opacity===0.4 && mesh(base()).material.wireframe`))
    await ev("tree.load(row('stratum'),'render')")
    check('渲染轨重载保留参数',await poll(`tree.status(row('stratum')).loaded && mesh(base()).material.color.getHexString()==='12abef'`))
    await ev('__geomine.settlement.enable(true)')
    check('P4 开启临时恢复曲面',await poll("h.settlementStore.enabled && !mesh(base()).material.wireframe && !base().getObjectByName('feature-edges')"))
    await ev('__geomine.settlement.enable(false)')
    check('P4 退出恢复线框与边缘',await poll("mesh(base()).material.wireframe && !!base().getObjectByName('feature-edges')"))
    await ev(`[...document.querySelectorAll('.module-rail button')].find(b=>b.textContent.includes('模型')).click()`)
    await ev(`pref.setRepresentation({}); tree.rows.stratum.slice(1).forEach(tree.unload); tree.select(row('stratum'))`)
    await sleep(500)
    check('初始无辅助几何',await ev(`!base().getObjectByName('feature-edges') && !base().getObjectByName('representation-points')`))
    stats.fps = {}
    for (const [value,assertion] of Object.entries({
        'Surface': 'm.visible && !m.wireframe && !edges && !points',
        'Surface With Edges': 'm.visible && edges?.geometry.instanceCount>0',
        'Wireframe': 'm.visible && m.wireframe && !edges',
        'Points': '!m.visible && points?.material.size===1',
        'Feature Edges': '!m.visible && edges?.geometry.instanceCount>0 && edges.material.linewidth===2',
        'Outline': "!m.visible && !!base().getObjectByProperty('type','Box3Helper') && !edges && !points",
    })) {
        await ev(`mode('${value}');style({pointSize:1,lineWidth:2})`)
        await sleep(300)
        check(value, await ev(`(()=>{const m=mesh(base()).material,edges=base().getObjectByName('feature-edges'),points=base().getObjectByName('representation-points');return ${assertion}})()`))
        stats.fps[value] = await ev('frameRate()')
        if(value==='Surface With Edges') await ev("window.oldEdge=base().getObjectByName('feature-edges'); true")
        if(value==='Points') await ev("window.oldPoint=base().getObjectByName('representation-points'); true")
        if(value==='Feature Edges') check('复用边缘缓存',await ev("oldEdge===base().getObjectByName('feature-edges')"))
        await shot('mode-'+value.replaceAll(' ','-'))
    }
    await ev("mode('Points')")
    check('复用点缓存',await ev("oldPoint===base().getObjectByName('representation-points')"))
    await ev("mode('Feature Edges');style({featureAngle:5})")
    const count = "base().getObjectByName('feature-edges').geometry.instanceCount"
    const a=await ev(count)
    await ev('style({featureAngle:85})')
    const b=await ev(count)
    check('增大特征角减少边数',a>b, a+' → '+b)
    await ev(`window.released=0; for(const helper of [oldPoint,base().getObjectByName('feature-edges')]) helper.geometry.addEventListener('dispose',()=>released++);tree.unload(row('stratum'))`)
    check('卸载释放缓存几何',await ev('released===2'))
    await ev(`pref.setRepresentation({});group('stratum')`)
    await poll('h.modelManager.getAllModels().length===8')
    console.log('FPS',stats.fps)
    await ev(`style({color:'#ffaa11',opacity:0.6});h.store.lodEnabled=true;__geomine.setView({distanceFactor:6})`)
    const far = await poll('base().userData.lowDetail && mesh(base()).material.opacity===0.6',{timeout:5000})
    const low = await ev('mesh(base()).geometry.index?.count')
    await ev(`h.store.lodEnabled=false;__geomine.fitView(1)`)
    check('远景减面及高模恢复保留颜色和透明度',far && await ev(`!base().userData.lowDetail && mesh(base()).geometry.index.count>${low} &&
        mesh(base()).material.color.getHexString()==='ffaa11' && mesh(base()).material.opacity===0.6`),String(low))
    // 故障只影响目标文件；第二次请求继续真实下载。
    const initialRequests = network.traffic.length
    await ev(`window.originalFetch=window.fetch
        window.fetch=(url,options)=>{
            if(String(url).includes('/assets/'+row('stratum').id+'/file')) {
                window.fetch=originalFetch
                return Promise.reject(new Error('controlled failure'))
            }
            return originalFetch(url,options)
        }
        tree.unload(row('stratum'));tree.load(row('stratum'))`)
    check('单项失败保留七个模型',await poll(`tree.status(row('stratum')).error && h.modelManager.getAllModels().length===7`,{timeout:4000}))
    await click('[data-kind=stratum] .resource-row [data-load]')
    check('重试仅下载目标',await poll('h.modelManager.getAllModels().length===8') && network.traffic.length===initialRequests+1)
    check('按需文件均鉴权，没有静态模型回退',network.traffic.every(t=>t.bearer && !t.url.includes('/static/models')))
    const prefsUrl = api+'/visual-preferences/me'
    const before = await get(prefsUrl)
    const write = (revision, preferences) => fetch(prefsUrl,{
        method:'PUT',headers:{...auth,'Content-Type':'application/json','If-Match':'"'+revision+'"'},body:JSON.stringify(preferences)
    })
    for(const path of ['/assets','/boreholes','/boreholes?scope=RESOURCE','/auxiliary-models','/auxiliary-models/1/file','/assets/35/file?variant=render','/visual-preferences/me']){
        check('匿名请求被拒 '+path,(await fetch(api+path)).status===401)
    }
    const invalid = await write(before.revision,{...before.preferences,representation:{objects:{'borehole:missing':{opacity:0.5}}}})
    check('未知对象键拒绝且不推进版本',invalid.status===400 && (await get(prefsUrl)).revision===before.revision)
    await click('button[title=设置]')
    await poll("!!document.querySelector('.ws-nav button')")
    await click('.ws-nav button:nth-child(3)')
    await sleep(600)
    await shot('05-settings-1280')
    await viewport(1920,1080)
    await sleep(400)
    await shot('06-settings-1920')
    const future = JSON.parse(JSON.stringify(before.preferences))
    future.representation={categories:{roadway:{visible:false}},objects:{'stratum:L01':{color:'#ffaa11',opacity:0.6,mode:'Points',pointSize:7,featureAngle:43,lineWidth:2,edgeColor:'#27ddff'},
        'borehole:J001':{clip:false},'workingFace:working_faces':{visible:false}},quickLoad:['roadway','workingFace']}
    const next = before.revision+1
    try {
        await ev(`pref.setRepresentation(${JSON.stringify(future.representation)})`)
        await click('.workspace-settings .ws-footer .el-button--primary')
        const saved=await poll('pref.revision==='+next,{timeout:5000})
        check('个人配置显式保存',saved)
        const stale=await write(before.revision,before.preferences)
        check('过期 revision 409',stale.status===409)
        const current=await get(prefsUrl)
        check('同版本 Java 存储对象与一键组合',current.preferences.representation.objects?.['borehole:J001']?.clip===false &&
            current.preferences.representation.quickLoad?.join(',')==='roadway,workingFace')
        await send('Page.reload',{ignoreCache:true})
        await sleep(1400)
        await boot()
        check('刷新恢复样式，首屏不按保存组合自动请求',await ev(`base().getObjectByName('representation-points')?.material.size===7 && tree.quick.includes('roadway') && !tree.rows.roadway`))
        const second=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',
            ['--headless=new','--disable-gpu','--enable-unsafe-swiftshader','--remote-debugging-port=9376',page],{stdio:'ignore'})
        try {
            await sleep(1700)
            const list=await (await fetch('http://127.0.0.1:9376/json/list')).json()
            const socket=new WebSocket(list.find(t=>t.type==='page').webSocketDebuggerUrl)
            await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject})
            let ok=false
            for(let i=1;i<=50&&!ok;i++){
                await sleep(300)
                const result=await new Promise(resolve=>{
                    socket.onmessage=e=>resolve(JSON.parse(e.data))
                    socket.send(JSON.stringify({id:i,method:'Runtime.evaluate',params:{expression:`window.__geomine?.handles.modelManager.getAllModels()[0]?.object.getObjectByName('representation-points')?.material.size`}}))
                })
                ok=result.result?.result?.value===7
            }
            socket.close()
            check('同账号另一独立浏览器上下文读取样式',ok)
        } finally { second.kill() }
        await ev(`window.aborted=false;window.oldManager=h.modelManager
            const original=window.fetch
            window.fetch=(url,opts)=>{
                if(String(url).includes('/versions/7/assets/'+row('stratum').id+'/file')) {
                    window.inflight=true
                    return new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>{
                        window.aborted=true; reject(new DOMException('Abort','AbortError'))
                    }))
                }
                return original(url,opts)
            }
            tree.unload(row('stratum'));tree.load(row('stratum'))`)
        await poll('window.inflight',{timeout:3000})
        await ev("__geomine.setVersion('8')")
        check('切版本取消下载并清空旧场景',await poll('window.aborted && oldManager.getAllModels().length===0 && __geomine.context().versionId==="8"',{timeout:7000}))
        check('备用版本不继承正式版参数',await poll(`!pref.preferences.representation.objects?.['stratum:L01']`))
    } finally {
        const current = await get(prefsUrl)
        if(current.revision===next && current.preferences.representation.objects?.['stratum:L01']?.pointSize===7) {
            check('恢复测试前配置', (await write(current.revision,before.preferences)).ok)
        }
    }
    return stats
}
