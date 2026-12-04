// 기본 장식 창의 설치와 회전을 사용하고 손님의 실제 착석은 게임의 벤치 로직에 맡긴다.
var PicnicTable = (function () {
    "use strict";
    // 멀미 착석과 통행은 게임 설정에서 선택하며 공원에 저장된 값을 우선한다.
    var settings={allowNauseaOnly:false,allowGuestTransit:false,allowStaffTransit:false};
    var IDS = {
        marker:"custom.scenery_large.picnic_table4", seat:"rct2.footpath_item.bench1",
        access:"rct2.footpath_banner.bn1", surface:"openrct2.footpath_surface.invisible",
        railings:"openrct2.footpath_railings.invisible"
    };
    var TYPES={marker:"large_scenery",seat:"footpath_addition",access:"banner",surface:"footpath_surface",railings:"footpath_railings"};
    var ALLOCATOR="custom.footpath_banner.picnic_access_network";
    // 기존 네 종류의 저장 순서는 유지하고 사용자가 지정한 그림의 재질 변형을 뒤에 추가한다.
    var VARIANTS=[IDS.marker,"custom.scenery_large.picnic_table4_round","custom.scenery_large.picnic_table4_beach","custom.scenery_large.picnic_table4_log",
        "custom.scenery_large.picnic_table4_plastic","custom.scenery_large.picnic_table4_space","custom.scenery_large.picnic_table4_stone","custom.scenery_large.picnic_table4_medieval"];
    // 배포 도구가 그림과 정의의 해시로 채운다. 이전 그림이 설치된 참가자도 새 전송용 식별자를 자동으로 받는다.
    var TRANSFER_VARIANTS=["custom.scenery_large.picnic_table4_sync_fac1a4eba6f2","custom.scenery_large.picnic_table4_round_sync_3c5f2435e6e1","custom.scenery_large.picnic_table4_beach_sync_534838040527","custom.scenery_large.picnic_table4_log_sync_57db44343a03","custom.scenery_large.picnic_table4_plastic_sync_9c9261c3a026","custom.scenery_large.picnic_table4_space_sync_03131a21966c","custom.scenery_large.picnic_table4_stone_sync_6c8b1b37b05c","custom.scenery_large.picnic_table4_medieval_sync_152cc0203958"];
    var LEGACY_DAMAGED=VARIANTS.map(function(id){return id+"_damaged";});
    var LEGACY_VARIANTS=VARIANTS.map(function(id){return id.replace("scenery_large","scenery_small");});
    var RENDERERS=["custom.footpath_item.picnic_render_wood","custom.footpath_item.picnic_render_round","custom.footpath_item.picnic_render_beach","custom.footpath_item.picnic_render_log",
        "custom.footpath_item.picnic_render_plastic","custom.footpath_item.picnic_render_space","custom.footpath_item.picnic_render_stone","custom.footpath_item.picnic_render_medieval"];
    var DELTAS=[[-1,0],[0,1],[1,0],[0,-1]], GHOST=64, LIFT=0, ROOT_LIFTS=[0,0,16,16], SEAT_STATUS=165, DISPLAY_RISE=1, loadedLift=0;
    var FOOD=/^(burger|chips|iceCream|candyfloss|pizza|popcorn|hotDog|tentacle|toffeeApple|doughnut|chicken|pretzel|funnelCake|beefNoodles|friedRiceNoodles|wontonSoup|meatballSoup|fruitJuice|soybeanMilk|sujongkwa|sujeonggwa|subSandwich|cookie|roastSausage|coffee|lemonade|chocolate|drink|icedTea)$/i;
    var objects={},tables=[],tableByKey={},tablesByCell={},previews=[],guards=[],pending={},visits={},ticks=0,busy=false,dirty=false;
    var staffSafe={},staffRoutes={},staffRouteCache={},staffCleaning={},staffCells={},outgoing={},seatCooldown={};
    var recoverySearches={},recoveryCursor=0,recoveryBusy=false,externalPickup=null;
    var internalInterrupts={},refundDue=0,placementWalls=null,pathLinks=[],pathPlacement=null;
    var seatings={},lastView=0;
    var ready=false,multiplayerClock=false,runtime=null,events=[],pickups={},flushRequested=false;
    var bannerPreviews={},previewScanNeeded=true,hostPrepared=false;
    function reindexStaffCells(){
        // 테이블과 실제 출입 보도를 칸별로 합치고 겹친 높이는 같은 칸의 목록에 넣어 중복 조회를 피한다.
        staffCells={};
        function add(p){var k=p.x+":"+p.y,cell=staffCells[k];
            if(!cell)cell=staffCells[k]={x:p.x,y:p.y,heights:[]};
            if(cell.heights.indexOf(p.z)<0)cell.heights.push(p.z);
        }
        tables.forEach(function(t){add(t);(t.entries||[]).forEach(add);});
    }
    function nearbyStaff(){
        // 공원 전체 직원 목록 대신 대상 칸의 같은 높이에 있는 직원만 모은다.
        var people={};
        Object.keys(staffCells).forEach(function(k){var cell=staffCells[k];
            map.getAllEntitiesOnTile("staff",{x:cell.x*32,y:cell.y*32}).forEach(function(s){
                if(s.type==="staff"&&cell.heights.some(function(z){return Math.abs(s.z-z)<8;}))people[s.id]=s;
            });
        });
        // 이미 맡은 우회와 청소 복귀는 대상 칸을 벗어나도 해당 직원 번호만 추적하여 끝까지 처리한다.
        [staffRoutes,staffCleaning].forEach(function(records){Object.keys(records).forEach(function(id){
            if(people[id])return;
            var s=map.getEntity(Number(id));
            if(s&&s.type==="staff")people[id]=s;
            else {delete staffRoutes[id];delete staffCleaning[id];delete staffSafe[id];}
        });});
        Object.keys(staffSafe).forEach(function(id){if(!people[id])delete staffSafe[id];});
        // 지도에 저장된 엔티티 순서가 달라도 멀티 참가자의 처리 순서는 같게 유지한다.
        return Object.keys(people).map(Number).sort(function(a,b){return a-b;}).map(function(id){return people[id];});
    }
    function multiplayer(){return network.mode!=="none";}
    // 이미 정해진 요소를 고치는 보조 액션은 같은 틱에서 실행한다. 읽기 전용 콜백 밖에서 후속 지도를 고친다.
    function internalAction(name,args,callback){
        if(!multiplayer()){context.executeAction(name,args,callback);return;}
        var result=null;
        context.executeAction(name,args,function(r){result=r;});
        if(!result)throw new Error("Picnic Table: internal action did not complete synchronously.");
        if(callback)callback(result);
    }
    // 화면 회전과 로컬 타이머 대신 저장 공원의 공통 틱을 사용한다. 싱글 공원을 서버로 열 때 남은 대기 시간도 보존한다.
    function sharedClock(){
        if(!multiplayer())return;
        if(!multiplayerClock){
            var delta=date.ticksElapsed-ticks;
            Object.keys(visits).forEach(function(id){var v=visits[id];v.start+=delta;if(typeof v.progress==="number")v.progress+=delta;});
            Object.keys(seatCooldown).forEach(function(id){seatCooldown[id]+=delta;});
            Object.keys(recoverySearches).forEach(function(id){if(recoverySearches[id].retry)recoverySearches[id].retry+=delta;});
            multiplayerClock=true;
        }
        ticks=date.ticksElapsed;
    }
    // 중도 접속 지도에 예약, 복귀, 청소 경로와 아직 처리하지 않은 건축 이벤트를 함께 넣는다.
    // 저장소의 객체 참조를 갱신해 매 틱 디스크에 설정 파일을 쓰지 않는다.
    function snapshot(){
        if(!multiplayer()||!ready)return;
        var storage=context.getParkStorage("Picnic Table 4");
        if(!runtime){runtime={schema:1};storage.set("multiplayerV1",runtime);}
        runtime.objects=objects;runtime.loadedLift=loadedLift;runtime.tables=tables;runtime.guards=guards;runtime.pending=pending;runtime.pathLinks=pathLinks;
        runtime.settings=settings;runtime.visits=visits;runtime.seatings=seatings;runtime.ticks=ticks;
        runtime.staffSafe=staffSafe;runtime.staffRoutes=staffRoutes;runtime.staffRouteCache=staffRouteCache;runtime.staffCleaning=staffCleaning;
        runtime.outgoing=outgoing;runtime.seatCooldown=seatCooldown;runtime.recoverySearches=recoverySearches;runtime.recoveryCursor=recoveryCursor;
        runtime.externalPickup=externalPickup;runtime.pickups=pickups;runtime.refundDue=refundDue;runtime.events=events;
    }
    function hydrate(saved){
        if(!saved||saved.schema!==1)return false;
        runtime=saved;objects=saved.objects;loadedLift=saved.loadedLift;tables=saved.tables;guards=saved.guards;pending=saved.pending;pathLinks=saved.pathLinks;
        settings=saved.settings;visits=saved.visits;seatings=saved.seatings;ticks=saved.ticks;
        staffSafe=saved.staffSafe;staffRoutes=saved.staffRoutes;staffRouteCache=saved.staffRouteCache;staffCleaning=saved.staffCleaning;
        outgoing=saved.outgoing;seatCooldown=saved.seatCooldown;recoverySearches=saved.recoverySearches;recoveryCursor=saved.recoveryCursor;
        externalPickup=saved.externalPickup;pickups=saved.pickups;refundDue=saved.refundDue;events=saved.events;
        ready=true;multiplayerClock=true;reindexTables();dirty=true;save();return true;
    }
    // 내부 정산과 초기화는 서버만 요청하며 공원 옵션은 서버 또는 공원 설정 권한을 가진 사람만 바꾼다.
    function hostQuery(e){return !multiplayer()||e.player===0?{cost:0}:{error:1,errorTitle:"Picnic Table",errorMessage:"Only the server can run this action."};}
    function canConfigure(id){
        if(!multiplayer()||id===0)return true;
        var p=network.players.filter(function(p){return p.id===id;})[0];
        return !!p&&network.groups.some(function(g){return g.id===p.group&&g.permissions.indexOf("park_properties")>=0;});
    }
    function requestRefund(){if(refundDue&&network.mode!=="client")context.executeAction("picnic-table-nochange",{});}
    function refreshSettings(){
        if(typeof ui==="undefined")return;
        var w=ui.getWindow("picnic-table-settings");if(!w)return;
        Object.keys(settings).forEach(function(k){var control=w.findWidget(k);control.isChecked=settings[k];control.isDisabled=!canConfigure(multiplayer()?network.currentPlayer.id:0);});
    }
    function flushEvents(){
        if(!ready)return;sharedClock();
        var batch=events;events=[];
        batch.forEach(function(e){
            if(e.kind==="resize"){resizeMap(e.args);return;}
            placementWalls=e.walls||null;pathPlacement=e.path||null;onExecute(e);
        });
        placementWalls=null;pathPlacement=null;snapshot();
    }
    function requestFlush(){
        if(network.mode!=="server"||flushRequested||!ready)return;
        flushRequested=true;
        context.executeAction("picnic-table-flush",{},function(){flushRequested=false;});
    }
    // 출입 제어는 기본 오브젝트로 처리하여 방장에게만 설치된 추가 파일을 나중에 불러오지 않는다.
    function submitGuard(g,k){
        if(network.mode!=="server")return;
        context.executeAction("picnic-table-guard",{key:k||guardKey(g)});
    }
    // 화면마다 다른 임시 표지 번호가 실제 출입 표지 번호 배정에 영향을 주지 않도록 원작처럼 먼저 회수한다.
    // 미리보기만 화면별 기록으로 관리하고 실제 좌석과 공원 저장에는 포함하지 않는다.
    function rememberBannerPreview(e){
        if(!(e.args.flags&GHOST)||e.result.error||typeof e.result.bannerIndex!=="number")return;
        var removals={bannerplace:"bannerremove",wallplace:"wallremove",largesceneryplace:"largesceneryremove"},name=removals[e.action];
        if(!name)return;
        var a=e.args,z=e.result.position?e.result.position.z:a.z;
        bannerPreviews[e.result.bannerIndex]={action:name,id:e.result.bannerIndex,args:{x:a.x,y:a.y,z:z+(e.action==="bannerplace"?16:0),direction:a.direction,tileIndex:0,flags:104}};
    }
    function clearBannerPreviews(){
        if(previewScanNeeded){
            previewScanNeeded=false;
            // 플러그인을 다시 불러오기 전에 이미 떠 있던 미리보기도 한 번만 읽어 초기 기록에 포함한다.
            for(var y=1;y<map.size.y-1;y++)for(var x=1;x<map.size.x-1;x++)map.getTile(x,y).elements.forEach(function(p){
                if(!p.isGhost||typeof p.bannerIndex!=="number"||(p.type==="large_scenery"&&p.sequence!==0))return;
                var name=p.type==="banner"?"bannerremove":p.type==="wall"?"wallremove":p.type==="large_scenery"?"largesceneryremove":null;
                if(name)bannerPreviews[p.bannerIndex]={action:name,id:p.bannerIndex,args:{x:x*32,y:y*32,z:p.baseZ,direction:p.direction,tileIndex:0,flags:104}};
            });
        }
        var items=bannerPreviews;bannerPreviews={};
        Object.keys(items).forEach(function(id){var item=items[id],a=item.args,t={x:a.x/32,y:a.y/32};
            if(valid(t)&&map.getTile(t.x,t.y).elements.some(function(p){return p.isGhost&&p.bannerIndex===item.id;}))internalAction(item.action,a);
        });
    }
    function completeGuard(a){
        var g=pending[a.key];if(!g)return {cost:0};delete pending[a.key];
        if(!valid(g))return {cost:0};
        var point=parts(g,false),path=point.base||point.seat;
        if(!path||!(path.edges&(1<<g.direction)))return {cost:0};
        clearBannerPreviews();
        var created=false;
        internalAction("bannerplace",{x:g.x*32,y:g.y*32,z:g.z,direction:g.direction,object:objects.access,primaryColour:0,flags:40},function(r){
            if(r.error)return;
            created=true;
            g.id=r.bannerIndex;delete g.request;delete g.result;guards.push(g);
            var banner=findGuard(g);if(banner)banner.isHidden=true;
            internalAction("bannersetstyle",{id:g.id,type:2,parameter:1,flags:40},function(r){
                if(r.error)console.log("Picnic Table: could not restrict access.");else orderGuard(g);
            });
        });
        if(created)syncGuards();
        dirty=true;save();snapshot();return {cost:0};
    }
    function retireAllocator(){
        var old=objectManager.getAllObjects("banner").filter(function(o){return o.identifier===ALLOCATOR;})[0];
        if(old){
            clearBannerPreviews();
            // 이전 멀티 버전에서 설치 도중 저장한 출입 표지는 원작 정의로 옮긴 뒤 내부 항목을 내린다.
            for(var y=1;y<map.size.y-1;y++)for(var x=1;x<map.size.x-1;x++)map.getTile(x,y).elements.forEach(function(p){
                if(p.type!=="banner"||p.isGhost||p.object!==old.index)return;
                p.object=objects.access;p.isNoEntry=true;
                var g={x:x,y:y,z:p.baseZ-16,direction:p.direction,id:p.bannerIndex};
                if(!guards.some(function(existing){return existing.id===g.id;}))guards.push(g);
                p.isHidden=true;
            });
            objectManager.unload(ALLOCATOR);
        }
        objects.allocator=null;pending={};dirty=true;
    }
    function retireAlternateMarkers(){
        if(!objects.alternates||!Object.keys(objects.alternates).length)return;
        var used={};
        for(var y=1;y<map.size.y-1;y++)for(var x=1;x<map.size.x-1;x++)map.getTile(x,y).elements.forEach(function(p){
            if(p.type!=="large_scenery"||objects.alternates[p.object]===undefined)return;
            if(!p.isGhost)used[p.object]=true;
            else if(p.sequence===0)internalAction("largesceneryremove",{x:x*32,y:y*32,z:p.baseZ,direction:p.direction,tileIndex:0,flags:104});
        });
        // 실제로 쓰이지 않는 이전 정의만 내려 설치 창에 같은 테이블이 두 번 나오지 않게 한다.
        objectManager.getAllObjects("large_scenery").forEach(function(o){
            if(objects.alternates[o.index]!==undefined&&!used[o.index]){objectManager.unload(o.identifier);delete objects.alternates[o.index];}
        });
    }
    function prepareHostObjects(){
        if(network.mode!=="server"||hostPrepared)return true;
        var research=park.research,before={stage:research.stage,progress:research.progress};
        // 최초 접속의 오브젝트 목록 협상보다 먼저 준비한다. 이미 연결된 참가자가 있을 때는 다시 로드하지 않는다.
        if(!loadObjects()){console.log("Picnic Table: install all table .parkobj files and restart OpenRCT2.");return false;}
        hostPrepared=true;context.executeAction("picnic-table-init",{research:before});return true;
    }
    // 두 원본 그림의 좌판 높이가 달라 화면 방향별 좌표를 따로 맞추고 같은 논리 좌석을 유지한다.
    // 좌측 그림의 아래 두 손님은 화면에서 오른쪽 한 도트와 아래 한 도트를 추가로 옮긴다.
    var VIEW_SEATS=[[[12,13],[12,21],[26,13],[26,20]],[[14,25],[22,25],[12,12],[21,12]],
        [[26,20],[26,13],[12,21],[12,13]],[[21,12],[12,12],[22,25],[14,25]]];
    // 통행 허용은 기존 일반 보도를 사용하며 길 밖 좌석을 새 보도 통로로 만들지 않는다.
    function guestPassage(t){return settings.allowGuestTransit&&!t.offPath;}
    // 표시 이름이 바뀌어도 기존 공원 설정과 좌석 기록은 같은 저장 공간을 사용한다.
    function loadSettings(){
        var saved=context.getParkStorage("Picnic Table 4").get("settingsV1",{})||{};
        Object.keys(settings).forEach(function(k){if(typeof saved[k]==="boolean")settings[k]=saved[k];});
    }
    // 설정 변경도 게임 액션 안에서 처리하여 일시 정지 중 출입 표지와 저장값을 안전하게 갱신한다.
    function changeSetting(a){
        settings[a.key]=a.value;
        if(a.key==="allowGuestTransit"&&a.value)Object.keys(outgoing).forEach(function(id){
            var t=tableByKey[key(outgoing[id].origin)],g=map.getEntity(Number(id));
            var here=g&&{x:Math.floor(g.x/32),y:Math.floor(g.y/32),z:g.z};
            if(t&&guestPassage(t)&&here&&valid(here)&&parts(here,false).base){delete outgoing[id];var v=visits[id];if(v&&v.exiting)delete visits[id];}
        });
        if(a.key==="allowStaffTransit"){staffSafe={};staffRoutes={};staffRouteCache={};}
        dirty=true;reconcile();save();snapshot();refreshSettings();return {cost:0};
    }
    function openSettings(){
        var existing=ui.getWindow("picnic-table-settings");if(existing){existing.bringToFront();return;}
        var options=[
            ["allowNauseaOnly","Allow resting for nausea","Picnic tables only. Tired or eating guests can always sit."],
            ["allowGuestTransit","Allow guests to pass through","Uses existing paths."],
            ["allowStaffTransit","Allow staff to pass through","Cleaners can enter to sweep litter and vomit."]
        ],widgets=[];
        options.forEach(function(option,i){var k=option[0],y=28+i*22;
            widgets.push({type:"checkbox",name:k,x:12,y:y,width:276,height:14,text:option[1],tooltip:option[2],isChecked:settings[k],isDisabled:!canConfigure(multiplayer()?network.currentPlayer.id:0),onChange:function(value){
                context.executeAction("picnic-table-settings",{key:k,value:value,flags:8},function(result){
                    var w=ui.getWindow("picnic-table-settings");if(w)w.findWidget(k).isChecked=settings[k];
                    if(result.error)ui.showError("Picnic Table Settings","Could not change this setting.");
                });
            }});
        });
        widgets.push({type:"label",x:12,y:100,width:276,height:14,text:"Cleaners can still enter to sweep."});
        ui.openWindow({classification:"picnic-table-settings",title:"Picnic Table Settings",width:300,height:124,widgets:widgets});
    }
    function key(t){return t.x+":"+t.y+":"+t.z;}
    // 테이블 수가 많아도 착석 손님과 직원의 위치를 전체 목록 검색 없이 바로 찾는다.
    function reindexTables(){
        tableByKey={};tablesByCell={};
        tables.forEach(function(t){tableByKey[key(t)]=t;var cell=t.x+":"+t.y;(tablesByCell[cell]||(tablesByCell[cell]=[])).push(t);});
        reindexStaffCells();
    }
    // 지도 확장·축소와 위치 이동은 엔진이 요소를 옮긴 뒤 관리 좌표도 함께 갱신한다.
    // 좌석 번호와 예약은 유지하고 지도 밖으로 잘린 기록 및 경로 캐시만 버린다.
    function resizeMap(a){
        var dx=a.shiftX||0,dy=a.shiftY||0,keys={};
        function shifted(p){return p?{x:p.x+dx,y:p.y+dy,z:p.z}:null;}
        function shiftedKey(k){var p=k.split(":");return (Number(p[0])+dx)+":"+(Number(p[1])+dy)+":"+p[2];}
        tables=tables.filter(function(t){var old=key(t);t.x+=dx;t.y+=dy;t.entries=[];if(!valid(t))return false;keys[old]=key(t);return true;});
        previews=previews.filter(function(t){t.x+=dx;t.y+=dy;return valid(t);});
        guards=guards.filter(function(g){g.x+=dx;g.y+=dy;return valid(g);});
        pathLinks=pathLinks.filter(function(g){g.x+=dx;g.y+=dy;return valid(g);});
        [seatings,visits].forEach(function(records){Object.keys(records).forEach(function(id){var next=keys[records[id].table];if(next)records[id].table=next;else delete records[id];});});
        Object.keys(outgoing).forEach(function(id){var r=outgoing[id];r.origin=shifted(r.origin);r.entry=shifted(r.entry);
            if(!valid(r.origin)){delete outgoing[id];return;}
            if(r.entry&&!valid(r.entry))r.entry=null;
            r.x+=dx*32;r.y+=dy*32;if(r.arrived)r.arrived.tile=shiftedKey(r.arrived.tile);
        });
        staffSafe={};staffRoutes={};staffRouteCache={};staffCleaning={};recoverySearches={};
        if(multiplayer())Object.keys(pending).forEach(function(k){pending[k].x+=dx;pending[k].y+=dy;});else pending={};
        reindexTables();dirty=true;reconcile();save();
    }
    function guardKey(g){return key(g)+":"+g.direction;}
    function valid(t){return t.x>=1&&t.y>=1&&t.x<map.size.x-1&&t.y<map.size.y-1;}
    function loadObjects(){
        // 이전 전용 좌석은 원작 벤치로 이관한 뒤 설치 목록에서 제거한다.
        var previous=objectManager.getAllObjects("footpath_addition").filter(function(o){return o.identifier==="custom.footpath_item.picnic_seat";})[0];
        objects.previousSeat=previous?previous.index:null;
        var oldNative=objectManager.getAllObjects("footpath_addition").filter(function(o){return o.identifier==="rct2tt.footpath_item.medbench";})[0];
        objects.oldNativeSeat=oldNative?oldNative.index:null;
        // 이전 내부 오브젝트는 저장 파일 이관에만 사용하고 기본 메뉴에서는 제거한다.
        [["legacySeat","footpath_addition","custom.footpath_item.picnic_table4"],
         ["legacyAccess","banner","custom.footpath_banner.picnic_access"]].forEach(function(e){
            var obj=objectManager.getAllObjects(e[1]).filter(function(o){return o.identifier===e[2];})[0];
            objects[e[0]]=obj?obj.index:null;
        });
        var ready=Object.keys(IDS).every(function(k){
            if(k==="marker")return true;
            var obj=objectManager.getAllObjects(TYPES[k]).filter(function(o){return o.identifier===IDS[k];})[0];
            if(!obj)obj=objectManager.load(IDS[k]);
            if(!obj)return false;
            objects[k]=obj.index;return true;
        });
        objects.markers=[];
        var selected=multiplayer()?TRANSFER_VARIANTS:VARIANTS;
        ready=ready&&selected.length===8&&selected.every(function(id){
            var obj=objectManager.getAllObjects("large_scenery").filter(function(o){return o.identifier===id;})[0]||objectManager.load(id);
            if(!obj)return false;objects.markers.push(obj.index);return true;
        });
        objects.marker=objects.markers[0];objects.alternates={};
        objectManager.getAllObjects("large_scenery").forEach(function(o){
            if(objects.markers.indexOf(o.index)>=0)return;
            for(var i=0;i<VARIANTS.length;i++)if(o.identifier===VARIANTS[i]||o.identifier.indexOf(VARIANTS[i]+"_sync_")===0){objects.alternates[o.index]=i;break;}
        });
        objects.legacyDamaged=LEGACY_DAMAGED.map(function(id){var o=objectManager.getAllObjects("large_scenery").filter(function(o){return o.identifier===id;})[0];return o?o.index:null;});
        objects.renderers=RENDERERS.map(function(id){var obj=objectManager.getAllObjects("footpath_addition").filter(function(o){return o.identifier===id;})[0];return obj?obj.index:null;});
        objects.legacyMarkers=LEGACY_VARIANTS.map(function(id){var obj=objectManager.getAllObjects("small_scenery").filter(function(o){return o.identifier===id;})[0];return obj?obj.index:null;});
        return ready;
    }
    function furnitureVariant(object){if(typeof object!=="number")return -1;var v=objects.markers.indexOf(object);if(v>=0)return v;
        if(objects.alternates&&objects.alternates[object]!==undefined)return objects.alternates[object];return (objects.legacyDamaged||[]).indexOf(object);}
    function isOldDamage(p){return p.type==="large_scenery"&&typeof p.object==="number"&&(objects.legacyDamaged||[]).indexOf(p.object)>=0;}
    function isFurniture(p){return p.type==="large_scenery"&&furnitureVariant(p.object)>=0;}
    function isMarker(p){return isFurniture(p)&&p.sequence===0;}
    function isLegacyMarker(p){return p.type==="small_scenery"&&objects.legacyMarkers.indexOf(p.object)>=0;}
    // 숨겨진 투명 보도라는 이유만으로 다른 시설을 이 모드의 좌석으로 가져오지 않는다.
    function seatAddition(p){return p.addition===objects.seat||(typeof objects.previousSeat==="number"&&p.addition===objects.previousSeat)||
        (typeof objects.oldNativeSeat==="number"&&p.addition===objects.oldNativeSeat);}
    function seatPath(p){return p.type==="footpath"&&((seatAddition(p)&&p.additionStatus===SEAT_STATUS)||
        (objects.renderers.indexOf(p.addition)>=0&&p.addition!==null)||(objects.legacySeat!==null&&p.addition===objects.legacySeat))&&
        p.surfaceObject===objects.surface&&p.railingsObject===objects.railings;}
    function parts(t,ghost){
        var tile=map.getTile(t.x,t.y),r={tile:tile,base:null,seat:null,marker:null,ground:null,baseIndex:-1,seatIndex:-1,markerIndex:-1,groundIndex:-1};
        tile.elements.forEach(function(p,i){
            if(p.type==="surface"){r.ground=p;r.groundIndex=i;}
            if(isMarker(p)&&p.isGhost===ghost&&
                (p.baseZ===t.z+LIFT||p.baseZ===t.z+loadedLift||p.baseZ===t.z)){r.marker=p;r.markerIndex=i;}
            if(p.baseZ!==t.z)return;
            if(seatPath(p)){if(p.isGhost===ghost){r.seat=p;r.seatIndex=i;}}
            else if(p.type==="footpath"&&!p.isGhost&&!r.base){r.base=p;r.baseIndex=i;}
        });
        return r;
    }
    // 좌석용 투명 보도를 일반 보도로 덮어쓰면 남는 숨김 표시와 좌석 표식을 실제 보도에서 제거한다.
    // 이 모드의 가구와 좌석이 확인된 칸만 복구하며, 다른 시설의 숨긴 보도와 투명 노면은 유지한다.
    function repairConvertedPath(t,ghost){
        var p=parts(t,ghost);if(ghost||!p.marker||!p.base)return p;
        var converted=seatAddition(p.base)&&p.base.additionStatus===SEAT_STATUS;
        var reveal=p.base.isHidden&&p.base.surfaceObject!==objects.surface&&(converted||p.seat||t.offPath);
        if(converted){p.base.addition=null;p.base.additionStatus=255;dirty=true;}
        if(reveal){
            p.base.isHidden=false;dirty=true;
            // 숨김 해제는 내부 요소 순서를 바꾸므로 이전 요소 참조를 버리고 다시 찾는다.
            return parts(t,ghost);
        }
        return p;
    }
    function flatGround(p,z){return p&&p.baseZ===z&&p.slope===0&&p.waterHeight<=z&&p.hasOwnership;}
    // 받침을 허용하는 완전한 바닥판·기초 블록만 사용하고 지붕과 벽은 이름과 종류로 제외한다.
    function floorObject(e){
        if(e.type!=="small_scenery"&&e.type!=="large_scenery")return false;
        if(isFurniture(e)||isLegacyMarker(e))return false;
        var object=objectManager.getObject(e.type,e.object);if(!object)return false;
        var name=object.identifier+" "+object.name;
        if(/roof|wall|지붕|벽/i.test(name)||!/floor|base|platform|deck|paving|foundation|slab|block|tile|바닥|기초|발판|플랫폼|블록/i.test(name))return false;
        if(e.type==="small_scenery"){
            var flags=object.flags,required=1|(1<<17)|(1<<23),excluded=(1<<8)|(1<<24)|(1<<25)|(1<<28);
            return (flags&required)===required&&!(flags&excluded);
        }
        var part=object.tiles[e.sequence];return part&&part.allowSupportsAbove&&part.corners===15;
    }
    function supportIndex(t,p){
        if(flatGround(p.ground,t.z))return p.groundIndex;
        if(!p.ground||(!p.ground.hasOwnership&&!p.ground.hasConstructionRights)||p.ground.waterHeight>t.z)return -1;
        var found=-1;
        p.tile.elements.forEach(function(e,i){if(!e.isGhost&&e.clearanceZ===t.z&&floorObject(e))found=i;});
        return found;
    }
    // 길 밖 테이블의 출입구는 같은 높이의 인접 일반 보도에서만 찾는다.
    function groundEntries(t){
        var entries=[];
        for(var d=0;d<4;d++){
            var n={x:t.x+DELTAS[d][0],y:t.y+DELTAS[d][1],z:t.z,direction:(d+2)&3};
            if(!valid(n)||(tableByKey[key(n)]&&!guestPassage(tableByKey[key(n)])))continue;
            var p=parts(n,false).base;
            if(p&&!p.isQueue&&p.slopeDirection===null)entries.push(n);
        }
        return entries;
    }
    // 테이블과 인접 보도가 모두 지면보다 높은 경우에만 난간 연결을 추가한다.
    // 지면 테이블의 착석 출입은 유지하되 노면을 옆으로 늘리지 않는다.
    function elevatedEntries(t){
        var ground=parts(t,false).ground;
        if(!t.offPath||!ground||ground.baseZ>=t.z)return [];
        return groundEntries(t).filter(function(n){var ground=parts(n,false).ground;return ground&&ground.baseZ<n.z;});
    }
    // 공중 테이블과 같은 높이의 보도 경계만 열어 난간과 노면이 출입구로 이어지게 한다.
    // 원래 열린 방향은 소유하지 않고, 추가한 연결만 기록하여 철거 후 원상 복구한다.
    function syncPathLinks(){
        var desired={},owned={};
        tables.forEach(function(t){elevatedEntries(t).forEach(function(n){desired[guardKey(n)]=n;});});
        function realNeighbour(g){
            var n={x:g.x+DELTAS[g.direction][0],y:g.y+DELTAS[g.direction][1],z:g.z};
            if(!valid(n))return false;
            return map.getTile(n.x,n.y).elements.some(function(p){
                if(p.type!=="footpath"||p.isGhost||seatPath(p)||!(p.edges&(1<<((g.direction+2)&3))))return false;
                if(p.slopeDirection===null)return p.baseZ===g.z;
                return (p.baseZ===g.z&&p.slopeDirection===g.direction)||
                    (p.baseZ+16===g.z&&p.slopeDirection===((g.direction+2)&3));
            });
        }
        pathLinks=pathLinks.filter(function(g){
            var k=guardKey(g),p=valid(g)?parts(g,false).base:null;
            if(desired[k]&&p&&!p.isQueue&&p.slopeDirection===null){owned[k]=true;return true;}
            // 테이블 자리에 실제 길이 생겼다면 그 연결은 정상 보도로 넘겨 유지한다.
            if(p&&!p.isQueue&&p.slopeDirection===null&&!realNeighbour(g)&&(p.edges&(1<<g.direction)))p.edges&=~(1<<g.direction);
            dirty=true;return false;
        });
        Object.keys(desired).forEach(function(k){
            var g=desired[k],p=parts(g,false).base,bit=1<<g.direction;
            if(!p||p.isQueue||p.slopeDirection!==null)return;
            if(!(p.edges&bit)){
                p.edges|=bit;
                if(!owned[k]){pathLinks.push(g);owned[k]=true;}
                dirty=true;
            }
        });
    }
    function pathFor(args){
        var t={x:Math.floor(args.x/32),y:Math.floor(args.y/32),z:args.z};
        if(!valid(t))return null;
        var paths=map.getTile(t.x,t.y).elements.filter(function(p){return p.type==="footpath"&&!p.isGhost&&!seatPath(p);});
        if(args.z)paths=paths.filter(function(p){return p.baseZ===args.z;});
        paths.sort(function(a,b){return b.baseZ-a.baseZ;});
        if(!paths.length){
            var tile=map.getTile(t.x,t.y),heights=[];
            tile.elements.forEach(function(e){
                if(e.type==="surface"&&flatGround(e,e.baseZ))heights.push(e.baseZ);
                else if(!e.isGhost&&floorObject(e))heights.push(e.clearanceZ);
            });
            heights.sort(function(a,b){return b-a;});
            for(var i=0;i<heights.length;i++){
                if(args.z&&args.z!==heights[i])continue;
                t.z=heights[i];t.offPath=true;
                if(supportIndex(t,parts(t,false))>=0&&groundEntries(t).length)return t;
            }
            return null;
        }
        t.z=paths[0].baseZ;return t;
    }
    function guests(t){return map.getAllEntitiesOnTile("guest",{x:t.x*32,y:t.y*32}).filter(function(g){return g.z===t.z;});}
    function actuallySeated(g){
        var animation=g.animation;
        // 이동 중에도 sittingIdle을 반환하는 API 별칭을 실제 한 프레임 대기 자세와 구분한다.
        return animation.indexOf("sitting")===0&&(animation!=="sittingIdle"||g.animationLength===g.getAnimationSpriteIds("sittingIdle",0).length);
    }
    function hasFood(g){return g.items.some(function(i){return FOOD.test(i.type.replace(/_/g,""));});}
    // 제거된 눕기 버전의 기록만 한 번 정리하여 손님 정지와 전용 외형을 다음 저장에 남기지 않는다.
    function clearLegacyRest(){
        var storage=context.getParkStorage("Picnic Table 4"),records=storage.get("lyingRestV1",{})||{};
        Object.keys(records).forEach(function(id){
            var r=records[id],g=map.getEntity(Number(id)),site=r&&r.site;
            if(!r||r.phase!=="lying"||!g||g.type!=="guest"||g.id!==r.id)return;
            var named=g.name===r.name&&g.tshirtColour===r.shirt&&g.trousersColour===r.trousers;
            var posed=site&&r.pose&&g.x===r.pose.x&&g.y===r.pose.y&&g.z===site.z&&
                g.animation==="watchRide"&&g.getFlag("positionFrozen")&&g.getFlag("animationFrozen");
            if((!named&&!posed)||(!g.getFlag("positionFrozen")&&!g.getFlag("animationFrozen")))return;
            try{
                if(g.x>=0&&g.animation==="watchRide"){
                    if(site&&valid(site)&&sameTile(g,site)&&r.original&&sameTile(r.original,site)){
                        g.x=r.original.x;g.y=r.original.y;g.direction=r.original.direction;
                        g.destination=r.original.destination||{x:site.x*32+16,y:site.y*32+16};
                    }
                    g.animation="walking";
                }
            }finally{g.setFlag("animationFrozen",false);g.setFlag("positionFrozen",false);}
        });
        if(storage.has("lyingRestV1"))storage.set("lyingRestV1",{});
        // 이 모드의 구형 외형 슬롯만 원작으로 되돌리고 다른 외형 모드는 건드리지 않는다.
        objectManager.getAllObjects("peep_animations").forEach(function(o){
            if(o.identifier!=="custom.peep_animations.picnic_rest_guests")return;
            try{if(objectManager.load("rct2.peep_animations.guest",o.index))return;}
            catch(error){}
            console.log("Picnic Table: could not restore the default guest animations.");
        });
        dirty=true;
    }
    // 일반 벤치에 남은 구형 보조 좌석은 고유 표식과 투명 노면이 모두 맞을 때만 제거한다.
    function legacyRestSeat(p){return p.type==="footpath"&&!p.isGhost&&p.isHidden&&p.additionStatus===166&&
        seatAddition(p)&&p.surfaceObject===objects.surface&&p.railingsObject===objects.railings;}
    function seated(t){return guests(t).filter(function(g){return g.animation.indexOf("sitting")===0;}).length;}
    function save(){
        if(!dirty)return;
        if(multiplayer()){
            var data=context.getParkStorage("Picnic Table 4").getAll();
            data.tables=tables.map(function(t){return {x:t.x,y:t.y,z:t.z,rotation:t.rotation,variant:t.variant||0,offPath:!!t.offPath};});
            data.accessGuards=guards;data.pathLinksV1=pathLinks;data.blockedEdges=[];data.renderLift=LIFT;data.nativeBenchPose=true;
            data.returningV1=outgoing;data.seatingV2=seatings;data.settingsV1=settings;dirty=false;snapshot();return;
        }
        context.getParkStorage("Picnic Table 4").set("tables",tables.map(function(t){return {x:t.x,y:t.y,z:t.z,rotation:t.rotation,variant:t.variant||0,offPath:!!t.offPath};}));
        context.getParkStorage("Picnic Table 4").set("accessGuards",guards);
        context.getParkStorage("Picnic Table 4").set("pathLinksV1",pathLinks);
        context.getParkStorage("Picnic Table 4").set("blockedEdges",[]);
        context.getParkStorage("Picnic Table 4").set("renderLift",LIFT);
        context.getParkStorage("Picnic Table 4").set("nativeBenchPose",true);
        context.getParkStorage("Picnic Table 4").set("returningV1",outgoing);
        context.getParkStorage("Picnic Table 4").set("seatingV2",seatings);
        context.getParkStorage("Picnic Table 4").set("settingsV1",settings);
        dirty=false;
    }
    function reject(e,message){e.result.error=1;e.result.errorTitle="Picnic Table";e.result.errorMessage=message;}

    // 이전 저장 공원에서 불러온 음식 요소만 한 번 제거하고 호환 오브젝트를 메뉴에서 내린다.
    function clearLegacyMeals(){
        context.getParkStorage("Picnic Table 4").set("mealsV2",{});
        context.getParkStorage("Picnic Table 4").set("mealsV1",{});
        var old=objectManager.getAllObjects("large_scenery").filter(function(o){return o.identifier==="custom.scenery_large.picnic_meals";})[0];
        if(!old)return;
        for(var y=1;y<map.size.y-1;y++)for(var x=1;x<map.size.x-1;x++){
            var t={x:x,y:y};
            if(map.getTile(x,y).elements.some(function(e){return e.type==="large_scenery"&&e.object===old.index;}))
                removeOwned(t,function(e){return e.type==="large_scenery"&&e.object===old.index;});
        }
        objectManager.unload(old.identifier);
    }
    function localSeat(g,t){
        var x=g.x-t.x*32,y=g.y-t.y*32;
        // 역회전한 좌표로 같은 좌석을 판별하여 네 방향 모두 동일한 배치를 유지한다.
        for(var i=0;i<((4-t.rotation)&3);i++){var old=x;x=y;y=32-old;}
        return {x:x,y:y};
    }
    function seatSlot(g,t){
        var seat=seatings[g.id];if(seat&&seat.table===key(t))return seat.slot;
        var p=localSeat(g,t);return (p.x<16?0:2)+(p.y<16?0:1);
    }
    // 투명한 좌석 보도는 원래 보도 뒤에 추가하여 원래 길의 연결과 외형을 그대로 유지한다.
    function ensureSeat(t,ghost){
        var p=repairConvertedPath(t,ghost);
        var support=p.base?-1:supportIndex(t,p);
        if(!p.marker||(!p.base&&!(t.offPath&&support>=0))){t.seatReady=false;return;}
        // 상판은 뒤쪽 손님과 앞쪽 손님 사이에 정렬하고 실제 착석 좌표는 유지한다.
        p.marker.baseZ=t.z+LIFT;p.marker.clearanceZ=t.z+LIFT+4;p.marker.occupiedQuadrants=0;p.marker.isHidden=false;
        if(!p.seat){
            var clearance=p.base?p.base.clearanceZ:t.z+16,quadrants=p.base?p.base.occupiedQuadrants:15,index=(p.base?p.baseIndex:support)+1;
            p.tile.insertElement(index);
            var seat=p.tile.getElement(index);
            seat.type="footpath";seat.baseZ=t.z;seat.clearanceZ=clearance;seat.occupiedQuadrants=quadrants;
            seat.object=null;seat.surfaceObject=objects.surface;seat.railingsObject=objects.railings;
            seat.slopeDirection=null;seat.isQueue=false;seat.isGhost=ghost;seat.isWide=false;seat.corners=0;
            seat.addition=objects.seat;seat.additionStatus=SEAT_STATUS;seat.isAdditionGhost=ghost;seat.isAdditionBroken=false;
            p=parts(t,ghost);
        }
        p.seat.edges=(t.rotation&1)?5:10;p.seat.corners=0;p.seat.isWide=false;
        // 원작 벤치로 착석을 처리하며 별도의 파괴 방지 속성은 사용하지 않는다.
        p.seat.addition=objects.seat;p.seat.additionStatus=SEAT_STATUS;
        // 보이는 가구는 같은 오브젝트로 묶고 벤치 동작용 보도 부품은 선택되지 않도록 숨긴다.
        p.seat.isAdditionGhost=ghost;p.seat.isAdditionBroken=!!t.seatBlocked;
        if(!p.seat.isHidden)p.seat.isHidden=true;
        t.seatReady=true;
    }
    function removeOwned(t,predicate){
        var tile=map.getTile(t.x,t.y);
        // 숨김 표식이 요소 앞에 추가될 수 있으므로 숨김을 해제한 뒤 새 인덱스로 다시 찾는다.
        for(var i=tile.numElements-1;i>=0;i--){var p=tile.getElement(i);if(!predicate(p))continue;
            if(p.isHidden){
                var identity={type:p.type,z:p.baseZ,object:p.object,sequence:p.type==="large_scenery"?p.sequence:null,direction:p.direction,ghost:p.isGhost,surface:p.surfaceObject,railings:p.railingsObject,addition:p.addition,status:p.additionStatus};
                p.isHidden=false;
                // 숨김 해제 후에는 식별 조건이 달라질 수 있으므로 이미 선택한 요소의 고정 속성으로 다시 찾는다.
                for(var j=tile.numElements-1;j>=0;j--){var fresh=tile.getElement(j);
                    if(fresh.type===identity.type&&fresh.baseZ===identity.z&&fresh.object===identity.object&&(identity.sequence===null||fresh.sequence===identity.sequence)&&fresh.direction===identity.direction&&fresh.isGhost===identity.ghost&&fresh.surfaceObject===identity.surface&&fresh.railingsObject===identity.railings&&
                        (identity.type!=="footpath"||(fresh.addition===identity.addition&&fresh.additionStatus===identity.status))){tile.removeElement(j);break;}
                }
                i=tile.numElements;continue;
            }tile.removeElement(i);
        }
    }
    // 겹친 보도의 다른 테이블을 건드리지 않도록 각 조각의 순번으로 원래 설치 높이를 복원한다.
    function furnitureAt(p,t){return isFurniture(p)&&p.sequence>=0&&p.sequence<ROOT_LIFTS.length&&p.baseZ-ROOT_LIFTS[p.sequence]===t.z;}
    function clearFurniture(t,ghost){
        removeOwned(t,function(p){return p.isGhost===ghost&&(furnitureAt(p,t)||(isLegacyMarker(p)&&p.baseZ===t.z+loadedLift));});
    }
    function newMarker(t,ghost){
        ghost=!!ghost;var tile=map.getTile(t.x,t.y),object=objects.markers[t.variant||0];
        // 원래 식별자는 저장 호환에 남기고 지도상의 같은 부품만 현행 표시 정의로 옮긴다.
        tile.elements.forEach(function(p){if(p.type==="large_scenery"&&p.object!==object&&p.isGhost===ghost&&furnitureVariant(p.object)===(t.variant||0)&&p.baseZ===t.z+ROOT_LIFTS[p.sequence])p.object=object;});
        for(var sequence=0;sequence<ROOT_LIFTS.length;sequence++){
            var found=tile.elements.filter(function(p){return p.type==="large_scenery"&&p.object===object&&p.sequence===sequence&&p.isGhost===ghost&&p.baseZ===t.z+ROOT_LIFTS[sequence];})[0];
            if(!found){
                var index=tile.numElements;tile.insertElement(index);found=tile.getElement(index);
                found.type="large_scenery";found.object=object;found.sequence=sequence;found.direction=t.rotation;
                found.baseZ=t.z+ROOT_LIFTS[sequence];found.occupiedQuadrants=0;
                found.primaryColour=0;found.secondaryColour=0;found.tertiaryColour=0;found.isGhost=ghost;
            }
            // 뒤쪽 의자는 보도 위에 그려질 최소 정렬 높이를 유지해야 노면 아래로 사라지지 않는다.
            found.clearanceZ=found.baseZ+(sequence===1?8:4);
            if(found.isHidden)found.isHidden=false;
        }
    }

    // 이전 버전이 차단한 보도 연결을 한 번 복구하고 새 출입구 기록과 구분한다.
    function restoreLegacyEdges(){
        var storage=context.getParkStorage("Picnic Table 4"),legacy=storage.get("blockedEdges",[]);
        legacy.forEach(function(b){if(valid(b)){var p=parts(b,false).base;if(p)p.edges|=b.mask;}});
        if(legacy.length){storage.set("blockedEdges",[]);console.log("Picnic Table: restored legacy path connections.");}
    }
    function discover(){
        loadedLift=context.getParkStorage("Picnic Table 4").get("renderLift",0);
        restoreLegacyEdges();
        var old=context.getParkStorage("Picnic Table 4").get("tables",[]),remembered={},unusedLegacySigns=[],oldDamageTiles={};
        var savedLift=context.getParkStorage("Picnic Table 4").get("renderLift",0),oldLayout=!context.getParkStorage("Picnic Table 4").get("depthLayoutV1",false),nativeSeatUsed=false;
        old.forEach(function(t){remembered[key(t)]=t.rotation;});
        // 기존 공원에 놓인 전용 좌석은 숨김·파손·미리보기 상태를 보존하며 같은 원작 벤치로 바꾼다.
        function migrateSeat(p){
            if(p.type!=="footpath")return;
            var privateSeat=typeof objects.previousSeat==="number"&&p.addition===objects.previousSeat;
            var nativeSeat=typeof objects.oldNativeSeat==="number"&&p.addition===objects.oldNativeSeat;
            if(!privateSeat&&!(nativeSeat&&seatPath(p))){if(nativeSeat)nativeSeatUsed=true;return;}
            var status=p.additionStatus,broken=p.isAdditionBroken,ghost=p.isAdditionGhost;
            p.addition=objects.seat;p.additionStatus=status;p.isAdditionBroken=broken;p.isAdditionGhost=ghost;dirty=true;
        }
        // 이전 상판 높이는 같은 칸의 원점과 순번으로 이관해 겹친 높이의 다른 테이블을 건드리지 않는다.
        function migrateLayers(tile){
            if(!oldLayout)return;
            var elements=tile.elements,changes=[];
            elements.forEach(function(root){
                if(!isMarker(root))return;
                elements.forEach(function(p){
                    if(p.type!=="large_scenery"||p.object!==root.object||p.direction!==root.direction||p.isGhost!==root.isGhost)return;
                    if((p.sequence===2&&p.baseZ===root.baseZ+8)||(p.sequence===3&&p.baseZ===root.baseZ+24))
                        changes.push({part:p,z:root.baseZ+16});
                });
            });
            changes.forEach(function(c){c.part.baseZ=c.z;c.part.clearanceZ=c.z+4;c.part.occupiedQuadrants=0;});
        }
        guards=context.getParkStorage("Picnic Table 4").get("accessGuards",[]);
        pathLinks=context.getParkStorage("Picnic Table 4").get("pathLinksV1",[]);
        guards.forEach(function(g){
            map.getTile(g.x,g.y).elements.forEach(function(e){
                if(e.type==="banner"&&e.bannerIndex===g.id&&objects.legacyAccess!==null&&e.object===objects.legacyAccess){e.object=objects.access;e.isHidden=true;}
            });
        });
        for(var y=1;y<map.size.y-1;y++)for(var x=1;x<map.size.x-1;x++){
            removeOwned({x:x,y:y},legacyRestSeat);
            migrateLayers(map.getTile(x,y));
            map.getTile(x,y).elements.forEach(function(p){
                migrateSeat(p);
                if(isOldDamage(p))oldDamageTiles[x+":"+y]={x:x,y:y};
                if(isMarker(p)&&!p.isGhost)
                    tables.push({x:x,y:y,z:p.baseZ,rotation:p.direction,variant:furnitureVariant(p.object),offPath:!parts({x:x,y:y,z:p.baseZ},false).base});
                else if(isLegacyMarker(p)&&!p.isGhost)
                    tables.push({x:x,y:y,z:p.baseZ-savedLift,rotation:p.direction,variant:objects.legacyMarkers.indexOf(p.object),offPath:!parts({x:x,y:y,z:p.baseZ-savedLift},false).base});
                else if(seatPath(p)&&!p.isGhost){
                    var t={x:x,y:y,z:p.baseZ,rotation:remembered[x+":"+y+":"+p.baseZ]};
                    t.offPath=!parts(t,false).base;
                    if(t.rotation===undefined)t.rotation=p.edges===5?1:0;
                    if(!parts(t,false).marker)tables.push(t);
                }else if(p.type==="banner"&&objects.legacyAccess!==null&&p.object===objects.legacyAccess){
                    // 이전 빈 팻말 항목으로 잘못 설치한 표지판도 정식 철거하여 남은 빈 슬롯을 정리한다.
                    unusedLegacySigns.push({x:x*32,y:y*32,z:p.baseZ,direction:p.direction,flags:32});
                }
            });
        }
        var seen={};tables.forEach(function(t){if(!seen[key(t)]||t.variant!==undefined)seen[key(t)]=t;});tables=Object.keys(seen).map(function(k){return seen[k];});
        reindexTables();
        // 이전 작은 장식 표식과 보이는 보도 부품을 같은 모양의 단일 선택 오브젝트로 이관한다.
        // 이전 파손 그림은 정상 테이블로 바꾸고 좌석은 기본 나무 벤치로 이관한다.
        tables.forEach(function(t){removeOwned(t,function(p){return isLegacyMarker(p)||(isOldDamage(p)&&!p.isGhost&&furnitureAt(p,t));});newMarker(t);ensureSeat(t,false);});
        var stillUsed={};Object.keys(oldDamageTiles).forEach(function(k){var t=oldDamageTiles[k];map.getTile(t.x,t.y).elements.forEach(function(p){if(isOldDamage(p))stillUsed[p.object]=true;});});
        if(multiplayer()||typeof ui==="undefined"||!ui.tool)LEGACY_DAMAGED.forEach(function(id,i){var index=(objects.legacyDamaged||[])[i];if(typeof index==="number"&&!stillUsed[index]){objectManager.unload(id);objects.legacyDamaged[i]=null;}});
        unusedLegacySigns.forEach(function(args){internalAction("bannerremove",args);});
        if(objects.legacySeat!==null){objectManager.unload("custom.footpath_item.picnic_table4");objects.legacySeat=null;}
        if(objects.legacyAccess!==null){objectManager.unload("custom.footpath_banner.picnic_access");objects.legacyAccess=null;}
        var restoreOldPose=!context.getParkStorage("Picnic Table 4").get("nativeBenchPose",false);
        tables.forEach(function(t){ensureSeat(t,false);if(restoreOldPose)restoreNativePose(t);alignSeats(t);});
        if(typeof objects.previousSeat==="number"||typeof objects.oldNativeSeat==="number"||oldLayout){
            // 편집기에서 지도 가장자리에 놓은 전용 좌석도 정리한 뒤 참조가 사라진 오브젝트를 내린다.
            function border(x,y){var tile=map.getTile(x,y);tile.elements.forEach(migrateSeat);migrateLayers(tile);}
            for(var x=0;x<map.size.x;x++){border(x,0);border(x,map.size.y-1);}
            for(var y=1;y<map.size.y-1;y++){border(0,y);border(map.size.x-1,y);}
        }
        if(typeof objects.previousSeat==="number"){objectManager.unload("custom.footpath_item.picnic_seat");objects.previousSeat=null;}
        // 자동으로 불러온 MEDBENCH는 참조가 없어졌을 때만 내리고 사용자가 직접 놓은 원작 벤치는 보존한다.
        if(typeof objects.oldNativeSeat==="number"&&!nativeSeatUsed)objectManager.unload("rct2tt.footpath_item.medbench");
        objects.oldNativeSeat=null;
        context.getParkStorage("Picnic Table 4").set("depthLayoutV1",true);
        loadRenderers();
        dirty=true;
    }
    function loadRenderers(){
        // 호환용 파일은 저장 공원을 여는 데만 사용하고 이관 후에는 메뉴에 중복으로 남기지 않는다.
        RENDERERS.forEach(function(id){if(objectManager.getAllObjects("footpath_addition").some(function(o){return o.identifier===id;}))objectManager.unload(id);});
        LEGACY_VARIANTS.forEach(function(id){if(objectManager.getAllObjects("small_scenery").some(function(o){return o.identifier===id;}))objectManager.unload(id);});
        objects.renderers=[];objects.legacyMarkers=[];
        var research=park.research,stage=research.stage,progress=research.progress;
        research.inventedItems=research.inventedItems;
        research.stage=stage;research.progress=progress;
    }

    function findGuard(g){
        return map.getTile(g.x,g.y).elements.filter(function(e){return e.type==="banner"&&e.bannerIndex===g.id&&(e.object===objects.access||e.object===objects.allocator);})[0];
    }
    // 다른 높이의 보도가 겹쳐도 진입 제어가 해당 보도 바로 뒤에만 연결되도록 요소 순서를 맞춘다.
    function orderGuard(g){
        var tile=map.getTile(g.x,g.y),els=tile.elements,from=-1,to=-1;
        els.forEach(function(e,i){
            if(e.type==="banner"&&e.bannerIndex===g.id)from=i;
            if(e.type==="footpath"&&!e.isGhost&&e.baseZ===g.z&&to<0&&(!seatPath(e)||g.tableBoundary))to=i+1;
        });
        if(from<0||to<0)return;
        while(to<els.length&&els[to].type==="banner"&&els[to].object===objects.access&&els[to].baseZ===g.z+16)to++;
        if(from===to||from===to-1)return;
        var data=tile.data,stride=data.length/els.length,rows=[];
        for(var i=0;i<els.length;i++)rows.push(data.slice(i*stride,(i+1)*stride));
        var row=rows.splice(from,1)[0];if(from<to)to--;rows.splice(to,0,row);
        var result=new Uint8Array(data.length);
        rows.forEach(function(row,i){row[1]=(row[1]&127)|(i===rows.length-1?128:0);result.set(row,i*stride);});
        tile.data=result;
    }
    function removeGuard(g){
        var banner=findGuard(g);
        if(!banner)return;
        internalAction("bannerremove",{x:g.x*32,y:g.y*32,z:banner.baseZ,direction:banner.direction,flags:40});
    }
    // 보도 자체 대신 보이지 않는 진입 금지 표지판으로 통과 손님만 우회시킨다.
    function syncGuards(){
        var occupied={},desired={};tables.forEach(function(t){occupied[key(t)]=true;t.entries=[];});
        tables.forEach(function(t){
            var elements=parts(t,false),base=elements.base,path=base||elements.seat;
            if(t.offPath){
                t.entries=groundEntries(t);
                // 난간을 연 출입구도 착석용으로만 사용하고 일반 손님이 막다른 테이블로 들어가지 않게 한다.
                elevatedEntries(t).forEach(function(n){desired[guardKey(n)]={x:n.x,y:n.y,z:n.z,direction:n.direction,offPathEntry:true};});
            }
            if(!path)return;
            for(var d=0;d<4;d++){
                var n={x:t.x+DELTAS[d][0],y:t.y+DELTAS[d][1],z:t.z,direction:(d+2)&3};
                if(!valid(n))continue;
                // 테이블 사이의 경계는 양방향으로 막아 다른 테이블로 가는 통로로 사용하지 못하게 한다.
                if(occupied[key(n)]&&!(settings.allowGuestTransit&&base&&parts(n,false).base)){
                    if(path.edges&(1<<d)){var boundary={x:t.x,y:t.y,z:t.z,direction:d,tableBoundary:true};desired[guardKey(boundary)]=boundary;}
                    continue;
                }
                if(t.offPath||!base||!(base.edges&(1<<d)))continue;
                var p=parts(n,false).base;
                if(!p||p.isQueue||p.slopeDirection!==null||!(p.edges&(1<<n.direction)))continue;
                t.entries.push(n);desired[guardKey(n)]=n;
            }
        });
        reindexStaffCells();
        // 일반 보도의 통행을 켜도 길 밖 테이블의 출입구와 테이블 사이 경계는 보호한다.
        if(settings.allowGuestTransit)Object.keys(desired).forEach(function(k){
            if(!desired[k].offPathEntry&&!desired[k].tableBoundary)delete desired[k];
        });
        guards=guards.filter(function(g){
            if(!desired[guardKey(g)]){removeGuard(g);dirty=true;return false;}
            if(!findGuard(g)){dirty=true;return false;}
            g.tableBoundary=!!desired[guardKey(g)].tableBoundary;
            g.offPathEntry=!!desired[guardKey(g)].offPathEntry;
            orderGuard(g);return true;
        });
        var existing={};guards.forEach(function(g){existing[guardKey(g)]=true;});
        Object.keys(desired).forEach(function(k){
            if(existing[k]||pending[k])return;
            if(multiplayer()&&Object.keys(pending).some(function(request){return guardKey(pending[request])===k;}))return;
            var g=desired[k];
            if(multiplayer()){pending[k]=g;submitGuard(g);return;}
            pending[k]=true;
            internalAction("bannerplace",{x:g.x*32,y:g.y*32,z:g.z,direction:g.direction,object:objects.access,primaryColour:0,flags:40},function(r){
                delete pending[k];
                if(r.error)return;
                g.id=r.bannerIndex;guards.push(g);dirty=true;
                var banner=findGuard(g);if(banner)banner.isHidden=true;
                internalAction("bannersetstyle",{id:g.id,type:2,parameter:1,flags:40},function(r){
                    if(r.error)console.log("Picnic Table: could not restrict access.");else orderGuard(g);
                });
            });
        });
    }
    // 미리보기 정리는 해당 임시 테이블만 읽고 실제 테이블과 직원 경로 및 저장값은 갱신하지 않는다.
    function reconcilePreviews(){
        previews=previews.filter(function(t){
            var tile=map.getTile(t.x,t.y);
            var anchor=t.anchorZ===undefined?t.z:t.anchorZ;
            var root=tile.elements.some(function(p){return isMarker(p)&&p.isGhost&&p.baseZ===anchor;});
            if(!root)removeOwned(t,function(p){return p.isGhost&&(furnitureAt(p,t)||(seatPath(p)&&p.baseZ===t.z));});
            return root;
        });
    }
    function reconcile(){
        if(busy)return;busy=true;var invalid=[];
        try{
            function update(list,ghost){return list.filter(function(t){
                var p=repairConvertedPath(t,ghost);
                t.offPath=!p.base;
                if(!p.marker||(p.base&&(p.base.isQueue||p.base.slopeDirection!==null))||(!p.base&&supportIndex(t,p)<0)){
                    // 대기줄이나 경사로로 바뀌면 손님을 일으킨 뒤 가구와 좌석을 함께 정리한다.
                    returnOccupants(t);
                    if(!internalInterrupts[key(t)])invalid.push(t);
                    dirty=true;return false;
                }
                t.rotation=p.marker.direction;newMarker(t,ghost);ensureSeat(t,ghost);return true;
            });}
            tables=update(tables,false);
            reindexTables();
            syncPathLinks();
            // 미리보기 원본은 게임이 관리하는 높이를 유지하고 그리기용 복제만 추가한다.
            reconcilePreviews();
            syncGuards();
        }finally{busy=false;}
        invalid.forEach(function(t){interruptTable(t,function(){cleanupTable(t);save();});});
    }

    // 피로 회복과 식사는 두 버전 모두 허용하고 멀미 해소만 목적인 이용은 선택한 배포 규칙을 따른다.
    function seatPurpose(g){return g.energy<=50||((g.hunger<128||g.happiness<128)&&hasFood(g))||(settings.allowNauseaOnly&&g.nausea>170);}
    function wantsSeat(g){return g.isInPark&&!g.getFlag("leavingPark")&&!g.getFlag("positionFrozen")&&
        seatPurpose(g);}
    function sendTo(g,t){g.destination={x:t.x*32+16,y:t.y*32+16};}
    function sameTile(g,t){return Math.floor(g.x/32)===t.x&&Math.floor(g.y/32)===t.y&&g.z===t.z;}
    function exitFor(g,t){return (t.entries||[]).filter(function(e){var n=tableByKey[key(e)];return !n||guestPassage(n);}).sort(function(a,b){return Math.abs(g.x-a.x*32-16)+Math.abs(g.y-a.y*32-16)-Math.abs(g.x-b.x*32-16)-Math.abs(g.y-b.y*32-16);})[0];}
    // 입구와 테이블 중앙 및 실제 벤치 접근을 구분하고 같은 자리에서 왕복하는 움직임은 진행으로 인정하지 않는다.
    function visitProgress(g,t,v){
        if(ticks-v.start>480)return false;
        var phase=g.animation.indexOf("sitting")===0?2:sameTile(g,t)?1:0;
        var goal=phase===2?g.destination:{x:t.x*32+16,y:t.y*32+16},distance=Math.abs(g.x-goal.x)+Math.abs(g.y-goal.y);
        if(v.phase!==phase){v.phase=phase;v.best=distance;v.progress=ticks;}
        else if(distance+2<=v.best){v.best=distance;v.progress=ticks;}
        return ticks-v.progress<=160;
    }
    // 실패한 예약을 바로 다시 잡지 않도록 대기 시간을 주고 이미 보도에 있는 손님은 그 자리에서 정상 이동을 재개한다.
    function cancelVisit(g,t){
        delete visits[g.id];seatCooldown[g.id]=ticks+640;
        if(sameTile(g,t))beginReturn(g,t);
        else if(g.animation==="walking"&&Math.floor(g.destination.x/32)===t.x&&Math.floor(g.destination.y/32)===t.y){
            var entry=(t.entries||[]).filter(function(e){return sameTile(g,e);})[0];if(entry)sendTo(g,entry);
        }
    }
    // 이전 버전의 축소 좌표는 먼저 기본 좌표로 이관하고 현재 좌판 정렬은 alignSeats에서 처리한다.
    function restoreNativePose(t){
        guests(t).forEach(function(g){
            if(g.animation.indexOf("sitting")!==0)return;
            var dx=g.x-t.x*32,dy=g.y-t.y*32;
            if((t.rotation&1)===0&&(dx===9||dx===23)&&(dy===13||dy===19)){
                g.x=t.x*32+(dx===9?7:25);g.y=t.y*32+(dy===13?12:20);
            }else if((t.rotation&1)!==0&&(dx===13||dx===19)&&(dy===9||dy===23)){
                g.x=t.x*32+(dx===13?12:20);g.y=t.y*32+(dy===9?7:25);
            }
        });
    }
    // 사용자가 승인한 벤치 합성의 네 좌석에 맞추며 가장 왼쪽 손님만 추가로 한 도트 오른쪽에 둔다.
    function currentView(){return !multiplayer()&&typeof ui!=="undefined"?ui.mainViewport.rotation:0;}
    function alignSeats(t,view,people){
        if(multiplayer())view=0;else if(view===undefined)view=currentView();
        // 모든 테마에 같은 착석 좌표를 사용하며 걷는 중인 손님은 보정하지 않는다.
        (people||guests(t)).forEach(function(g){
            var dx=g.x-t.x*32,dy=g.y-t.y*32,seat=seatings[g.id];
            // 한 번 착석한 뒤의 식사 종료 프레임은 걷기 길이를 잠시 반환해도 같은 좌석으로 유지한다.
            if(g.animation.indexOf("sitting")!==0||(!(seat&&seat.table===key(t))&&!actuallySeated(g)))return;
            if(!seat||seat.table!==key(t)){
                // 착석 애니메이션이 먼저 시작된 이동 중에는 실제 벤치 좌표에 도착할 때까지 기다린다.
                var native=localSeat(g,t);
                if([7,8,10,12,22,24,25,26].indexOf(native.x)<0||[11,12,13,19,20,21].indexOf(native.y)<0)return;
                seat={table:key(t),slot:seatSlot(g,t)};seatings[g.id]=seat;dirty=true;
            }
            // 가구의 그림 오프셋과 함께 화면에서 정확히 한 도트 위로 올린다.
            var point=VIEW_SEATS[(t.rotation+view)&3][seat.slot],x=point[0]-DISPLAY_RISE,y=point[1]-DISPLAY_RISE;
            for(var i=0;i<((4-view)&3);i++){var old=x;x=y;y=32-old;}
            if(dx!==x)g.x=t.x*32+x;
            if(dy!==y)g.y=t.y*32+y;
        });
    }
    function fitView(view){tables.forEach(function(t){alignSeats(t,view);});}
    function tableAt(x,y,z){return (tablesByCell[x+":"+y]||[]).filter(function(t){return Math.abs(t.z-z)<8;})[0];}
    function staffPath(t){
        if(!valid(t))return null;
        var tile=map.getTile(t.x,t.y),found=-1;
        tile.elements.forEach(function(p,i){if(p.type==="footpath"&&!p.isGhost&&!seatPath(p)&&p.baseZ===t.z&&p.slopeDirection===null&&found<0)found=i;});
        return found<0?null:map.getPathNavigator({x:t.x*32,y:t.y*32},found,{includeQueues:true,includeWidePaths:true});
    }
    // 직원의 순찰 구역이나 담당 업무를 바꾸지 않고 같은 높이의 연결된 보도에서 짧은 우회로를 찾는다.
    function staffDetour(start,goal){
        var cacheKey=key(start)+">"+key(goal);
        if(staffRouteCache[cacheKey]!==undefined)return staffRouteCache[cacheKey];
        var queue=[{point:start,previous:-1}],seen={};seen[key(start)]=true;
        for(var head=0;head<queue.length&&head<768;head++){
            var node=queue[head],point=node.point;
            if(key(point)===key(goal)){
                var route=[];for(var at=head;at>=0;at=queue[at].previous)route.push(queue[at].point);
                route.reverse();staffRouteCache[cacheKey]=route;return route;
            }
            var nav=staffPath(point);if(!nav)continue;
            nav.getConnectedPaths().forEach(function(c){
                var p={x:Math.floor(c.position.x/32),y:Math.floor(c.position.y/32),z:c.position.z};
                if(c.isSloped||p.z!==start.z||seen[key(p)]||tableAt(p.x,p.y,p.z)||Math.abs(p.x-start.x)>20||Math.abs(p.y-start.y)>20)return;
                seen[key(p)]=true;queue.push({point:p,previous:head});
            });
        }
        staffRouteCache[cacheKey]=null;return null;
    }
    function staffExit(staff,t){
        var entries=(t.entries||[]).slice();
        if(!entries.length)entries=groundEntries(t);
        entries.sort(function(a,b){return Math.abs(staff.x-a.x*32-16)+Math.abs(staff.y-a.y*32-16)-Math.abs(staff.x-b.x*32-16)-Math.abs(staff.y-b.y*32-16);});
        return entries[0];
    }
    function tableLitter(t){return map.getAllEntitiesOnTile("litter",{x:t.x*32,y:t.y*32}).some(function(l){return Math.abs(l.z-t.z)<8;});}
    // 청소 명령과 순찰 구역을 유지하며 쓰레기가 있는 테이블에만 청소부의 작업 출입을 허용한다.
    function canCleanTable(s,t){return s.staffType==="handyman"&&(s.orders&1)&&
        (s.patrolArea.contains({x:t.x*32,y:t.y*32})||s.patrolArea.tiles.length===0);}
    function staffCleanup(s,here,occupied){
        if(s.staffType!=="handyman")return false;
        var work=staffCleaning[s.id],t=work&&tableByKey[work.table];
        // 물 주기나 쓰레기통 비우기 등 이미 진행 중인 다른 작업의 목적지는 바꾸지 않는다.
        if(s.animation!=="walking"&&s.animation!=="staffSweep"){if(work)delete staffCleaning[s.id];return false;}
        if(work){
            if(!t||Math.abs(s.z-t.z)>=8||Math.abs(s.x-t.x*32-16)+Math.abs(s.y-t.y*32-16)>128){delete staffCleaning[s.id];return false;}
            // 쓰레기가 사라진 프레임에도 빗자루 동작을 끝내고 보도 중앙까지 걸어서 복귀한다.
            if(occupied===t&&s.animation==="staffSweep")return true;
            if(work.exiting){
                if(Math.abs(s.x-work.entry.x*32-16)+Math.abs(s.y-work.entry.y*32-16)<=5){delete staffCleaning[s.id];return false;}
                sendTo(s,work.entry);return true;
            }
            if(tableLitter(t)&&canCleanTable(s,t)){
                if(occupied!==t)sendTo(s,t);
                return true;
            }
            if(occupied===t){work.exiting=true;sendTo(s,work.entry);return true;}
            delete staffCleaning[s.id];return false;
        }
        if(!(s.orders&1))return false;
        // 새 주변 청소 대상은 네 틱마다 찾고 이미 테이블 안에서 시작한 작업은 즉시 인계한다.
        if(ticks%4!==0&&!occupied)return false;
        var candidates=occupied?[occupied]:DELTAS.map(function(d){return tableAt(here.x+d[0],here.y+d[1],here.z);});
        for(var i=0;i<candidates.length;i++){
            t=candidates[i];if(!t||(!tableLitter(t)&&!(occupied===t&&s.animation==="staffSweep"))||!canCleanTable(s,t))continue;
            var entry=occupied===t?staffExit(s,t):(t.entries||[]).filter(function(p){return key(p)===key(here);})[0];
            if(!entry)continue;
            staffCleaning[s.id]={table:key(t),entry:{x:entry.x,y:entry.y,z:entry.z},exiting:false};delete staffRoutes[s.id];
            if(occupied!==t)sendTo(s,t);
            return true;
        }
        return false;
    }
    // 진입 예정 칸을 먼저 검사하고 드래그 배치나 잔디 작업으로 이미 들어온 경우에는 직전 안전 위치로 되돌린다.
    function staffTraffic(){
        if(!tables.length){staffRoutes={};staffSafe={};staffCleaning={};return;}
        nearbyStaff().forEach(function(s){
            var here={x:Math.floor(s.x/32),y:Math.floor(s.y/32),z:s.z};if(!valid(here)||s.animation==="hanging"||s.animation==="drowning")return;
            var occupied=tableAt(here.x,here.y,here.z),safe=staffSafe[s.id];
            if(staffCleanup(s,here,occupied))return;
            // 일반 직원 통행 스위치와 관계없이 청소 업무의 출입·청소·복귀를 먼저 처리한다.
            if(settings.allowStaffTransit)return;
            if(occupied){
                var exit=safe&&Math.abs(safe.x-s.x)+Math.abs(safe.y-s.y)<=64&&Math.abs(safe.z-s.z)<8&&!tableAt(Math.floor(safe.x/32),Math.floor(safe.y/32),safe.z)?safe:null;
                if(!exit){var n=staffExit(s,occupied);if(n)exit={x:n.x*32+16,y:n.y*32+16,z:n.z};}
                if(exit){s.x=exit.x;s.y=exit.y;s.z=exit.z;here={x:Math.floor(s.x/32),y:Math.floor(s.y/32),z:s.z};}
                else return;
            }
            staffSafe[s.id]={x:s.x,y:s.y,z:s.z};
            if(s.animation!=="walking"&&s.animation!=="staffMower")return;
            var route=staffRoutes[s.id];
            if(route){
                var next=route.points[route.index];
                if(!next||!staffPath(next)||tableAt(next.x,next.y,next.z)){delete staffRoutes[s.id];route=null;}
                else{
                    if(Math.abs(s.x-next.x*32-16)+Math.abs(s.y-next.y*32-16)<=4){route.index++;next=route.points[route.index];}
                    if(next){sendTo(s,next);return;}delete staffRoutes[s.id];
                }
            }
            var destination=s.destination,target=tableAt(Math.floor(destination.x/32),Math.floor(destination.y/32),s.z);
            if(!target&&!occupied)return;
            target=target||occupied;
            var dx=target.x-here.x,dy=target.y-here.y,goals=(target.entries||[]).filter(function(p){return key(p)!==key(here);});
            goals.sort(function(a,b){return ((b.x-target.x)*dx+(b.y-target.y)*dy)-((a.x-target.x)*dx+(a.y-target.y)*dy);});
            for(var i=0;i<goals.length;i++){
                var points=staffDetour(here,goals[i]);
                if(points&&points.length>1){staffRoutes[s.id]={points:points,index:1};sendTo(s,points[1]);return;}
            }
            // 연결된 우회 보도가 없으면 안전한 현재 칸으로 돌아서며 잔디 위 관리인도 테이블 칸을 피한다.
            var nav=staffPath(here),choices=[];
            if(nav)nav.getConnectedPaths().forEach(function(c){var p={x:Math.floor(c.position.x/32),y:Math.floor(c.position.y/32),z:c.position.z};if(!c.isSloped&&p.z===here.z&&!tableAt(p.x,p.y,p.z))choices.push(p);});
            if(!choices.length&&s.staffType==="handyman")for(var d=0;d<4;d++){
                var p={x:here.x+DELTAS[d][0],y:here.y+DELTAS[d][1],z:here.z};if(!valid(p)||tableAt(p.x,p.y,p.z))continue;
                var tile=map.getTile(p.x,p.y),ground=tile.elements.filter(function(e){return e.type==="surface";})[0];
                if(flatGround(ground,p.z)&&tile.elements.every(function(e){return e.type==="surface"||e.type==="footpath"||e.isGhost;}))choices.push(p);
            }
            sendTo(s,choices.length?choices[0]:here);
        });
        if(ticks%160===0)Object.keys(staffCleaning).forEach(function(id){var s=map.getEntity(Number(id));if(!s||s.type!=="staff")delete staffCleaning[id];});
        if(ticks%160===0)Object.keys(staffSafe).forEach(function(id){var s=map.getEntity(Number(id));if(!s||s.type!=="staff"){delete staffSafe[id];delete staffRoutes[id];}});
    }
    function beginReturn(g,t){
        if(guestPassage(t)&&sameTile(g,t))return;
        if(outgoing[g.id])return;
        if(g.getFlag("positionFrozen")||Math.abs(g.x-t.x*32-16)+Math.abs(g.y-t.y*32-16)>96)return;
        var current=parts({x:Math.floor(g.x/32),y:Math.floor(g.y/32),z:g.z},false).base;
        if(current&&!sameTile(g,t))return;
        var entry=exitFor(g,t);
        outgoing[g.id]={origin:{x:t.x,y:t.y,z:t.z},entry:entry?{x:entry.x,y:entry.y,z:entry.z}:null,age:0,stalled:0,x:g.x,y:g.y};
        if(visits[g.id])visits[g.id].exiting=true;
        dirty=true;if(entry)sendTo(g,entry);
    }
    // 비상 복귀는 다른 테이블과 대기줄을 제외하고 계속 걸어 나갈 연결 보도가 있는 평평한 보도만 사용한다.
    function recoveryRoad(t,connected){
        if(!t||!valid(t)||(tableByKey[key(t)]&&!guestPassage(tableByKey[key(t)])))return false;
        var p=parts(t,false),path=p.base;
        if(!path||path.isHidden||path.isQueue||path.slopeDirection!==null||!p.ground||
            (!p.ground.hasOwnership&&!p.ground.hasConstructionRights)||p.ground.waterHeight>t.z)return false;
        if(!connected)return true;
        var nav=map.getPathNavigator({x:t.x*32,y:t.y*32},p.baseIndex,{respectBanners:true,includeQueues:false,includeWidePaths:true});
        return nav.getConnectedPaths().some(function(c){var n={x:Math.floor(c.position.x/32),y:Math.floor(c.position.y/32),z:c.position.z};
            return (!tableByKey[key(n)]||guestPassage(tableByKey[key(n)]))&&!c.isQueue&&valid(n)&&!!parts(n,false).base;});
    }
    function recoveryExit(t){
        var k=key(t),s=recoverySearches[k];
        if(s&&s.entry&&!recoveryRoad(s.entry,true)){delete recoverySearches[k];s=null;}
        if(!s)s=recoverySearches[k]={origin:{x:t.x,y:t.y,z:t.z},radius:1,step:0,entry:null,fallback:null,retry:0};
        return s.entry;
    }
    // 막힌 테이블이 많아도 한 틱에 검사하는 칸 수를 제한하고 탐색 순서를 돌려 지도 전체 순회를 분산한다.
    function searchRecoveryPaths(){
        var keys=Object.keys(recoverySearches);if(!keys.length)return;
        for(var turn=0;turn<8;turn++){
            var s=recoverySearches[keys[recoveryCursor++%keys.length]];
            if(s.entry||s.retry>ticks)continue;
            for(var count=0;count<16&&!s.entry;count++){
                var r=s.radius,side=Math.floor(s.step/(2*r)),offset=s.step%(2*r),dx,dy;
                if(side===0){dx=-r+offset;dy=-r;}else if(side===1){dx=r;dy=-r+offset;}
                else if(side===2){dx=r-offset;dy=r;}else {dx=-r;dy=r-offset;}
                var pos={x:s.origin.x+dx,y:s.origin.y+dy};
                if(valid(pos))map.getTile(pos.x,pos.y).elements.forEach(function(e){
                    if(s.entry||e.type!=="footpath"||e.isGhost||e.isHidden||seatPath(e))return;
                    var p={x:pos.x,y:pos.y,z:e.baseZ};if(!recoveryRoad(p,true))return;
                    if(p.z===s.origin.z)s.entry=p;else if(!s.fallback)s.fallback=p;
                });
                if(++s.step>=8*r){s.step=0;s.radius++;}
                // 가까운 범위에서는 같은 높이를 우선하고 없으면 다른 높이의 연결 보도를 사용한다.
                if(s.radius>16&&s.fallback)s.entry=s.fallback;
                if(s.radius>Math.max(map.size.x,map.size.y)){s.radius=1;s.step=0;s.retry=ticks+160;break;}
            }
        }
    }
    // 기본 들어 올리기와 취소 액션으로 해당 손님 한 명의 이동 상태만 초기화하고 보도 위에 착지시킨다.
    // 사용자가 도구나 손님 집기를 사용 중이면 비상 복구를 기다려 기존 조작과 다른 손님을 건드리지 않는다.
    function recoverGuest(g,r,entry){
        var held=externalPickup===null?null:map.getEntity(externalPickup);
        var heldInNetwork=multiplayer()&&Object.keys(pickups).some(function(id){var p=map.getEntity(pickups[id]);return p&&p.x<0;});
        if(recoveryBusy||(held&&held.x<0)||heldInNetwork||(!multiplayer()&&typeof ui!=="undefined"&&ui.tool)||g.getFlag("positionFrozen")||!recoveryRoad(entry,true))return;
        var args={type:0,id:g.id,x:g.x,y:g.y,z:g.z,playerId:0,flags:40};recoveryBusy=true;
        internalAction("peeppickup",args,function(result){
            if(result.error){recoveryBusy=false;return;}
            g.y=entry.y*32+16;g.z=entry.z;
            internalAction("peeppickup",{type:1,id:g.id,x:entry.x*32+16,y:g.y,z:g.z,playerId:0,flags:40},function(){
                recoveryBusy=false;r.entry=entry;r.age=0;r.stalled=0;sendTo(g,entry);dirty=true;
            });
        });
    }
    // 모든 테이블에서 퇴장을 추적하며 일반 보도에 도착하여 다음 보도로 걷기 시작한 뒤에만 복귀를 완료한다.
    function returnToPaths(){
        Object.keys(outgoing).forEach(function(id){
            var r=outgoing[id],g=map.getEntity(Number(id));
            if(!g||g.type!=="guest"){delete outgoing[id];dirty=true;return;}
            if(g.getFlag("positionFrozen"))return;
            var here={x:Math.floor(g.x/32),y:Math.floor(g.y/32),z:g.z},current=valid(here)?parts(here,false).base:null;
            var table=tableByKey[key(here)];
            if(table&&g.animation.indexOf("sitting")===0&&(seatings[id]||actuallySeated(g))){delete outgoing[id];dirty=true;return;}
            if(current&&recoveryRoad(here,false)&&g.animation==="walking"){
                if(r.arrived&&key(here)!==r.arrived.tile){
                    delete outgoing[id];delete visits[id];seatCooldown[id]=ticks+320;dirty=true;return;
                }
                if(!r.arrived&&Math.abs(g.x-here.x*32-16)+Math.abs(g.y-here.y*32-16)<=5)r.arrived={tile:key(here)};
            }
            // 비정상 이동 상태로 다른 테이블 경계를 넘으려 해도 이전 자리로 돌려 통로로 이용하지 못하게 한다.
            if(table&&!guestPassage(table)&&key(table)!==key(r.origin)){
                g.x=Math.floor(r.x/32)===r.origin.x?r.x:r.origin.x*32+16;
                g.y=Math.floor(r.y/32)===r.origin.y?r.y:r.origin.y*32+16;
                here={x:Math.floor(g.x/32),y:Math.floor(g.y/32),z:g.z};current=parts(here,false).base;
            }
            if(Math.abs(g.x-r.origin.x*32-16)+Math.abs(g.y-r.origin.y*32-16)>128||Math.abs(g.z-r.origin.z)>24){delete outgoing[id];dirty=true;return;}
            if(!recoveryRoad(r.entry,false)){
                var origin=tableByKey[key(r.origin)],entries=origin&&!origin.offPath?(origin.entries||[]):groundEntries(r.origin);
                r.entry=entries.filter(function(e){return recoveryRoad(e,false);})[0]||null;
            }
            r.age++;if(g.x===r.x&&g.y===r.y)r.stalled++;else r.stalled=0;r.x=g.x;r.y=g.y;
            if(!current||(table&&!guestPassage(table)))delete r.arrived;
            if(!r.arrived){if(r.entry)sendTo(g,r.entry);else g.destination={x:g.x,y:g.y};}
            // 보도 연결이 없는 자리에서 되돌아서는 경우에만 경계 안쪽으로 복구하여 엔진이 보도를 다시 인식하게 한다.
            // 공중 받침의 좌석이 철거되어 추락을 시작하면 바로 옆 실제 보도 위에서 착지하게 한다.
            var landing=r.entry&&here.x===r.entry.x&&here.y===r.entry.y&&g.z>=r.entry.z&&g.z<=r.entry.z+16;
            var elevatedFall=r.entry&&!landing&&r.origin.z>map.getTile(r.origin.x,r.origin.y).elements.filter(function(e){return e.type==="surface";})[0].baseZ&&
                (g.z<r.entry.z||(!current&&!parts(r.origin,false).seat));
            if(elevatedFall){
                var cx=r.entry.x*32+16,cy=r.entry.y*32+16;
                var dx=r.origin.x-r.entry.x,dy=r.origin.y-r.entry.y;
                g.x=cx+(dx<0?-13:dx>0?13:0);g.y=cy+(dy<0?-13:dy>0?13:0);
                g.z=r.entry.z+8;sendTo(g,r.entry);r.stalled=0;
            }
            if((r.age>160&&(!r.entry||r.stalled>64))||r.age>512){var safe=recoveryExit(r.origin);if(safe)recoverGuest(g,r,safe);}
        });
        searchRecoveryPaths();
        if(ticks%320===0){var active={};Object.keys(outgoing).forEach(function(id){active[key(outgoing[id].origin)]=true;});
            Object.keys(recoverySearches).forEach(function(k){if(!active[k])delete recoverySearches[k];});}
    }
    // 휴식이나 식사를 원하는 손님만 예약하여 안내하고 통과 손님은 연결된 주변 보도로 보낸다.
    function traffic(){
        // 새 예약 후보만 네 틱마다 찾는다. 기존 접근과 착석 정렬 및 퇴장 처리는 매 틱 유지한다.
        var discoverNew=ticks%4===0;
        Object.keys(seatings).forEach(function(id){var s=seatings[id],g=map.getEntity(Number(id));
            var t=tableByKey[s.table];
            if(!g||g.type!=="guest"||g.animation.indexOf("sitting")!==0||!t||!sameTile(g,t)){
                if(g&&t)beginReturn(g,t);
                delete seatings[id];dirty=true;
            }
        });
        // 예약 수는 한 번 집계하고 변경분만 반영하여 테이블마다 전체 손님 목록을 순회하지 않는다.
        var reservedCounts={};
        Object.keys(visits).forEach(function(id){var v=visits[id];
            // 예약 손님도 해당 테이블의 실제 보도 입구에서만 접근하며 다른 테이블을 입구로 삼지 않는다.
            if(!v.sat&&!v.exiting){var g=map.getEntity(Number(id)),target=tableByKey[v.table];
                if(!g||!target||(!sameTile(g,target)&&!(target.entries||[]).some(function(e){return sameTile(g,e);}))){
                    if(g&&target&&Math.floor(g.destination.x/32)===target.x&&Math.floor(g.destination.y/32)===target.y)g.destination={x:g.x,y:g.y};
                    delete visits[id];return;
                }
                if(sameTile(g,target)&&g.animation.indexOf("sitting")===0&&(seatings[id]||actuallySeated(g)))v.sat=true;
                else if(!g.isInPark||g.getFlag("leavingPark")||!seatPurpose(g)||!visitProgress(g,target,v)){
                    cancelVisit(g,target);return;
                }
            }
            if(!v.exiting)reservedCounts[v.table]=(reservedCounts[v.table]||0)+1;
        });
        function putVisit(id,v){dropVisit(id);visits[id]=v;if(!v.exiting)reservedCounts[v.table]=(reservedCounts[v.table]||0)+1;}
        function dropVisit(id){var v=visits[id];if(v&&!v.exiting)reservedCounts[v.table]--;delete visits[id];}
        tables.forEach(function(t){
            var k=key(t),people=guests(t);
            // 멀미 목적으로 지나가는 손님이 기본 벤치 로직으로 앉지 않도록 해당 칸의 새 착석 검색만 잠시 막는다.
            var blocked=people.some(function(g){return ((g.nausea>170&&!seatPurpose(g))||seatCooldown[g.id]>ticks||outgoing[g.id])&&!seatings[g.id]&&
                (g.animation==="walking"||g.animation.indexOf("sitting")===0);});
            if(blocked!==!!t.seatBlocked){t.seatBlocked=blocked;var seat=parts(t,false).seat;if(seat)seat.isAdditionBroken=blocked;}
            alignSeats(t,undefined,people);
            // 실제 착석 손님을 먼저 집계하여 저장 공원 복귀와 예약 누락 상황에서도 네 자리 정원을 보존한다.
            function sitting(g){return g.animation.indexOf("sitting")===0&&(seatings[g.id]||actuallySeated(g));}
            people.forEach(function(g){if(!sitting(g))return;var v=visits[g.id];
                if(!v||v.table!==k)putVisit(g.id,{table:k,sat:true,start:ticks});
                else {if(v.exiting){v.exiting=false;reservedCounts[k]=(reservedCounts[k]||0)+1;}v.sat=true;}
            });
            people.forEach(function(g){
                if(outgoing[g.id])return;
                var v=visits[g.id];
                if(sitting(g))return;
                // 불러오기 직전 착석을 시도하던 손님도 새 예약으로 인계하되 실패 시 같은 시간 제한을 적용한다.
                if(!v&&(reservedCounts[k]||0)<4&&!(seatCooldown[g.id]>ticks)){
                    // 아직 분류하지 않은 보행자는 다음 탐색까지 테이블 중앙으로 안내해 다른 칸으로 통과하지 못하게 한다.
                    if(!discoverNew&&g.animation==="walking"){if(!guestPassage(t))sendTo(g,t);return;}
                    if(wantsSeat(g)){putVisit(g.id,{table:k,sat:false,start:ticks});v=visits[g.id];}
                }
                // 유효한 착석 접근 중에는 엔진이 고른 벤치 좌표를 테이블 중앙으로 덮어쓰지 않는다.
                if(v&&v.table===k&&!v.sat&&!v.exiting){if(g.animation.indexOf("sitting")!==0)sendTo(g,t);}
                else if(guestPassage(t)){if(v&&v.table===k)dropVisit(g.id);}
                else {if(v&&!v.exiting){reservedCounts[v.table]--;v.exiting=true;}beginReturn(g,t);}
            });
            if(!t.seatReady)return;
            (t.entries||[]).forEach(function(e){
                map.getAllEntitiesOnTile("guest",{x:e.x*32,y:e.y*32}).forEach(function(g){
                    if(g.z!==e.z)return;
                    if(outgoing[g.id])return;
                    if(seatCooldown[g.id]>ticks){var dst=g.destination;if(!guestPassage(t)&&Math.floor(dst.x/32)===t.x&&Math.floor(dst.y/32)===t.y)sendTo(g,e);return;}
                    var v=visits[g.id];
                    // 한 손님의 예약은 하나만 유지하여 같은 입구를 공유하는 다른 테이블이 목적지를 덮어쓰지 못하게 한다.
                    if(v&&v.table!==k)return;
                    if(v&&v.table===k){
                        if(v.sat||v.exiting){dropVisit(g.id);return;}
                        // 접근 중 피로나 식사 목적이 사라졌다면 예약도 취소하여 멀미만으로 계속 진입하지 않게 한다.
                        if(g.animation.indexOf("sitting")!==0)sendTo(g,t);return;
                    }
                    if(discoverNew&&(reservedCounts[k]||0)<4&&g.animation.indexOf("sitting")!==0&&wantsSeat(g)){
                        putVisit(g.id,{table:k,sat:false,start:ticks});sendTo(g,t);
                    }else if(!guestPassage(t)){var dst=g.destination;if(Math.floor(dst.x/32)===t.x&&Math.floor(dst.y/32)===t.y)sendTo(g,e);}
                });
            });
            // 이전 버전에서 테이블 옆 빈 평지로 빠진 손님도 같은 높이의 보도로 안내한다.
            if(t.offPath&&ticks%20===0)for(var dx=-1;dx<=1;dx++)for(var dy=-1;dy<=1;dy++){
                if(dx===0&&dy===0)continue;
                var n={x:t.x+dx,y:t.y+dy,z:t.z};if(!valid(n))continue;
                var p=parts(n,false);if(p.base||!flatGround(p.ground,t.z))continue;
                if(!p.tile.elements.every(function(e){return e.type==="surface"||e.isGhost;}))continue;
                map.getAllEntitiesOnTile("guest",{x:n.x*32,y:n.y*32}).forEach(function(g){
                    if(g.isInPark&&g.z===t.z&&g.animation==="walking"&&!g.getFlag("positionFrozen"))beginReturn(g,t);
                });
            }
        });
        returnToPaths();
        if(ticks%40===0)Object.keys(visits).forEach(function(id){
            var v=visits[id],g=map.getEntity(Number(id)),t=tableByKey[v.table];
            if(!g||!t||ticks-v.start>16000||(v.sat&&!sameTile(g,t)))delete visits[id];
        });
    }

    function cleanupTable(t){
        // 테이블 기록을 지우기 전에 퇴장 경로를 독립적으로 남겨 철거 뒤에도 실제 보도까지 안내한다.
        returnOccupants(t);
        clearFurniture(t,false);
        removeOwned(t,function(p){return seatPath(p)&&!p.isGhost&&p.baseZ===t.z;});
        tables=tables.filter(function(o){return key(o)!==key(t);});
        reindexTables();
        Object.keys(seatings).forEach(function(id){if(seatings[id].table===key(t))delete seatings[id];});
        Object.keys(visits).forEach(function(id){if(visits[id].table===key(t))delete visits[id];});
        staffRouteCache={};staffRoutes={};dirty=true;
    }
    function returnOccupants(t){
        if(t.offPath)t.entries=groundEntries(t);
        guests(t).forEach(function(g){beginReturn(g,t);});
        Object.keys(seatings).forEach(function(id){if(seatings[id].table===key(t)){
            var g=map.getEntity(Number(id));if(g&&g.type==="guest")beginReturn(g,t);
        }});
    }
    function interruptTable(t,done){
        returnOccupants(t);
        var seatIndex=parts(t,false).seatIndex;
        var k=key(t),path=map.getTile(t.x,t.y).elements.some(function(p){return p.type==="footpath"&&!p.isGhost&&p.baseZ===t.z;});
        if(!path){done();return;}
        // 기본 벤치와 같은 액션을 통해 실제 착석 상태를 걷기로 바꾼 후 표시 부품을 정리한다.
        internalInterrupts[k]=(internalInterrupts[k]||0)+1;
        internalAction("footpathadditionremove",{x:t.x*32,y:t.y*32,z:t.z,flags:40},function(){
            // 길 밖 좌석의 벤치가 액션으로 지워져도 방금 확인한 보도만 다시 표시하여 정리 대상임을 유지한다.
            var tile=map.getTile(t.x,t.y),seat=seatIndex>=0&&seatIndex<tile.numElements?tile.getElement(seatIndex):null;
            if(seat&&seat.type==="footpath"&&seat.baseZ===t.z&&seat.isHidden&&seat.surfaceObject===objects.surface&&seat.railingsObject===objects.railings&&seat.addition===null){
                seat.addition=objects.seat;seat.additionStatus=SEAT_STATUS;
            }
            internalInterrupts[k]--;if(!internalInterrupts[k])delete internalInterrupts[k];done();
        });
    }
    function removalTable(a){
        var x=Math.floor(a.x/32),y=Math.floor(a.y/32);
        return tables.filter(function(t){return t.x===x&&t.y===y&&((a.tileIndex>=0&&a.tileIndex<ROOT_LIFTS.length&&a.z===t.z+ROOT_LIFTS[a.tileIndex]));})[0];
    }
    function placementVariant(a){
        return furnitureVariant(a.object);
    }
    function placementKey(a){return [a.x,a.y,a.z,a.direction,a.object].join(":");}
    // 기본 보도 물품처럼 기존 시설은 실제 클릭에서 교체하고 점유된 자리에는 미리보기를 겹치지 않는다.
    function pathItemOccupied(p){return !!p.marker||!!(p.base&&p.base.addition!==null);}
    // 대형 장식의 기본 설치가 벽을 지우기 전에 값만 보관하며 조회 단계에서는 지도를 수정하지 않는다.
    function rememberPlacementWalls(a,tile){
        placementWalls={key:placementKey(a),walls:tile.elements.filter(function(p){return p.type==="wall";}).map(function(p){
            return {object:p.object,baseZ:p.baseZ,clearanceZ:p.clearanceZ,direction:p.direction,slope:p.slope,
                primaryColour:p.primaryColour,secondaryColour:p.secondaryColour,tertiaryColour:p.tertiaryColour,
                occupiedQuadrants:p.occupiedQuadrants,isGhost:p.isGhost,isHidden:p.isHidden,bannerText:p.bannerText};
        })};
    }
    // 벽과 울타리는 설치 장애물에서 제외하고 엔진이 지운 조각만 같은 위치·색상으로 복원한다.
    function restorePlacementWalls(a){
        var saved=placementWalls;placementWalls=null;
        if(!saved||saved.key!==placementKey(a))return;
        var tile=map.getTile(Math.floor(a.x/32),Math.floor(a.y/32)),counts={};
        function wallKey(p){return [p.object,p.baseZ,p.direction,p.isGhost].join(":");}
        tile.elements.forEach(function(p){if(p.type==="wall"){var k=wallKey(p);counts[k]=(counts[k]||0)+1;}});
        saved.walls.forEach(function(w){var k=wallKey(w);if(counts[k]){counts[k]--;return;}
            var index=tile.numElements;tile.insertElement(index);var p=tile.getElement(index);
            p.type="wall";p.baseZ=w.baseZ;p.clearanceZ=w.clearanceZ;p.direction=w.direction;p.object=w.object;p.slope=w.slope;
            p.primaryColour=w.primaryColour;p.secondaryColour=w.secondaryColour;p.tertiaryColour=w.tertiaryColour;
            p.occupiedQuadrants=w.occupiedQuadrants;p.isGhost=w.isGhost;
            if(w.bannerText!==null)p.bannerText=w.bannerText;
            // 숨김 표시는 요소 참조를 바꿀 수 있으므로 모든 속성을 복원한 다음 설정한다.
            if(w.isHidden)p.isHidden=true;
        });
    }
    function onQuery(e){
        var a=e.args,ghost=!!(a.flags&GHOST),capture=!multiplayer()||!!(a.flags&0x80000000);
        if(!ghost&&capture&&!e.result.error&&/^(footpathplace|footpathlayoutplace)$/.test(e.action)){
            var site={x:Math.floor(a.x/32),y:Math.floor(a.y/32),z:a.z},before=valid(site)?parts(site,false).base:null;
            pathPlacement={x:site.x,y:site.y,z:site.z,edges:before?before.edges:0};
        }
        if(e.action==="largesceneryplace"&&placementVariant(a)>=0){
            var t=pathFor(a);if(!t){reject(e,"Use a flat regular path, or owned flat ground or a floor platform beside one at the same height.");return;}
            var p=parts(t,false);
            if(p.base&&(p.base.isQueue||p.base.slopeDirection!==null)){reject(e,"Use a flat, regular footpath.");return;}
            // 기존 보도 시설은 실제 설치 때 교체하되 미리보기는 기본 벤치처럼 점유된 칸에 남기지 않는다.
            if(ghost&&pathItemOccupied(p)){reject(e,"An item is already placed here.");return;}
            var occupied=(p.base&&p.base.isBlockedByVehicle)||p.tile.elements.some(function(item){
                if(item.isGhost||item.type==="surface"||item.type==="wall")return false;
                if(item.type==="footpath"&&(item.baseZ===t.z||seatPath(item)))return false;
                if(isFurniture(item)||isLegacyMarker(item))return false;
                if(item.type==="banner"&&guards.some(function(g){return g.id===item.bannerIndex;}))return false;
                return item.baseZ<t.z+16&&item.clearanceZ>t.z;
            });
            if(occupied)reject(e,"This space is occupied by another structure.");
            else if(!ghost&&capture&&!e.result.error)rememberPlacementWalls(a,p.tile);
        }else if(e.action==="footpathadditionplace"){
            var t=tableByKey[key({x:Math.floor(a.x/32),y:Math.floor(a.y/32),z:a.z})];
            if(t&&(ghost||t.offPath))reject(e,t.offPath?"Place ordinary path items on a regular footpath.":"An item is already placed here.");
        }
    }
    function attach(e){
        var a=e.args,t=pathFor(a),ghost=!!(a.flags&GHOST),variant=placementVariant(a);if(!t||variant<0)return;
        var nativeZ=e.result.position&&e.result.position.z;
        // 자동 높이가 지면을 택했으면 방금 추가된 조각만 처리하여 아래층의 기존 테이블을 보존한다.
        if(typeof nativeZ==="number"&&nativeZ!==t.z){
            var tile=map.getTile(t.x,t.y),handled={};
            for(var index=tile.numElements-1;index>=0;index--){var part=tile.getElement(index);
                if(part.type!=="large_scenery"||part.object!==a.object||part.direction!==a.direction||part.isGhost!==ghost)continue;
                var sequence=part.sequence;
                if(sequence<0||sequence>=ROOT_LIFTS.length||part.baseZ!==nativeZ+ROOT_LIFTS[sequence]||handled[sequence])continue;
                handled[sequence]=true;
                // 미리보기의 원래 네 조각은 숨겨서 게임이 원래 높이에서 정상 취소할 수 있게 남긴다.
                if(ghost)part.isHidden=true;else tile.removeElement(index);
            }
        }
        var old=tableByKey[key(t)];
        var same=old&&old.rotation===a.direction&&(old.variant||0)===variant;
        t.rotation=a.direction;t.variant=variant;
        clearFurniture(t,ghost);newMarker(t,ghost);
        if(ghost){t.anchorZ=typeof nativeZ==="number"?nativeZ:t.z;previews=previews.filter(function(o){return key(o)!==key(t);});previews.push(t);ensureSeat(t,true);return;}
        tables=tables.filter(function(o){return key(o)!==key(t);});tables.push(t);dirty=true;
        reindexTables();
        ensureSeat(t,false);
        if(same&&e.result.cost){refundDue+=e.result.cost;requestRefund();}
        if(!same)interruptTable(t,function(){ensureSeat(t,false);save();});
    }
    // 길을 새로 그릴 때 엔진이 좌석 보도로 자동 연결한 방향도 새 연결로 기록한다.
    function adoptPathLinks(a){
        var before=pathPlacement;pathPlacement=null;
        var site={x:Math.floor(a.x/32),y:Math.floor(a.y/32),z:a.z};
        if(!before||key(before)!==key(site)||!valid(site))return;
        var path=parts(site,false).base;if(!path||path.isQueue||path.slopeDirection!==null)return;
        tables.forEach(function(t){if(!t.offPath)return;groundEntries(t).forEach(function(n){
            var bit=1<<n.direction;
            if(key(n)!==key(site)||(before.edges&bit)||!(path.edges&bit)||pathLinks.some(function(g){return guardKey(g)===guardKey(n);}))return;
            pathLinks.push(n);dirty=true;
        });});
    }
    function initialise(){
        clearLegacyRest();
        if(!loadObjects()){console.log("Picnic Table: install all table .parkobj files and restart OpenRCT2.");return false;}
        loadSettings();
        outgoing=context.getParkStorage("Picnic Table 4").get("returningV1",{});
        seatings=context.getParkStorage("Picnic Table 4").get("seatingV2",{});
        Object.keys(seatings).forEach(function(id){delete seatings[id].mealEligible;});
        ready=true;sharedClock();
        clearLegacyMeals();discover();retireAllocator();reconcile();retireAlternateMarkers();
        staffTraffic();dirty=true;save();snapshot();return true;
    }
    function onExecute(e){
            if(e.result.error)return;
            if(e.action==="peeppickup"&&!recoveryBusy){
                externalPickup=e.args.type===0?e.args.id:null;
                if(multiplayer()){if(e.args.type===0)pickups[e.args.playerId]=e.args.id;else delete pickups[e.args.playerId];}
            }
            var a=e.args,ghost=!!(a.flags&GHOST);
            // 커서 이동은 임시 가구만 붙이거나 정리하고 실제 설치와 철거에만 전체 갱신을 수행한다.
            if(ghost){
                if(e.action==="largesceneryplace"&&placementVariant(a)>=0){attach(e);reconcilePreviews();}
                else if(e.action==="largesceneryremove"&&previews.length)reconcilePreviews();
                return;
            }
            if(/^(footpathplace|footpathlayoutplace)$/.test(e.action))adoptPathLinks(a);
            if(/^(largesceneryplace|largesceneryremove|footpathplace|footpathlayoutplace|footpathremove|footpathadditionremove|clearscenery|tilemodify)$/.test(e.action)){staffRouteCache={};staffRoutes={};}
            if(e.action==="largesceneryplace"&&placementVariant(a)>=0){if(!ghost)restorePlacementWalls(a);attach(e);reconcile();save();return;}
            if(e.action==="largesceneryremove"){
                var t=removalTable(a);
                if(t&&!ghost){interruptTable(t,function(){cleanupTable(t);reconcile();save();});return;}
                reconcile();save();return;
            }
            if((e.action==="footpathadditionremove"||e.action==="footpathremove"||e.action==="footpathadditionplace")&&!ghost){
                var t=tables.filter(function(t){return t.x===Math.floor(a.x/32)&&t.y===Math.floor(a.y/32)&&t.z===a.z;})[0];
                if(t){
                    if(internalInterrupts[key(t)])return;
                    // 보도 삭제와 다른 보도 시설로 교체하는 동작도 기본 벤치처럼 전체 테이블을 함께 정리한다.
                    cleanupTable(t);reconcile();save();return;
                }
            }
            if(e.action==="clearscenery"){
                var x1=a.x1!==undefined?a.x1:a.left,y1=a.y1!==undefined?a.y1:a.top,x2=a.x2!==undefined?a.x2:a.right,y2=a.y2!==undefined?a.y2:a.bottom;
                tables.slice().forEach(function(t){
                    var p=parts(t,false),selected=(a.itemsToClear&16)&&typeof x1==="number"&&t.x*32>=Math.min(x1,x2)&&t.x*32<=Math.max(x1,x2)&&t.y*32>=Math.min(y1,y2)&&t.y*32<=Math.max(y1,y2);
                    if(selected||!p.marker||!p.seat)interruptTable(t,function(){cleanupTable(t);reconcile();save();});
                });
                reconcile();save();return;
            }
            if(/^(footpathplace|footpathlayoutplace|tilemodify|smallsceneryplace|smallsceneryremove)$/.test(e.action)){
                reconcile();save();
            }
    }
    function main(){
        var storage=context.getParkStorage("Picnic Table 4");
        // 초기화도 공유 액션에서 수행하여 서버 시작과 일시 정지 공원에서 같은 변경 순서를 보장한다.
        context.registerAction("picnic-table-init",hostQuery,function(e){
            if(!ready)initialise();else {loadObjects();flushEvents();retireAllocator();reconcile();retireAlternateMarkers();save();snapshot();}
            // 정의 로드가 기본 연구 진행률을 초기화하므로 서버가 준비 직전에 기록한 진행률로 되돌린다.
            if(e.args.research){park.research.stage=e.args.research.stage;park.research.progress=e.args.research.progress;}
            return {cost:0};
        });
        context.registerAction("picnic-table-flush",hostQuery,function(){flushEvents();return {cost:0};});
        context.registerAction("picnic-table-guard",hostQuery,function(e){flushEvents();return completeGuard(e.args);});
        context.registerAction("picnic-table-nochange",function(e){var q=hostQuery(e);return q.error?q:{cost:-refundDue,expenditureType:"landscaping"};},function(){
            var amount=refundDue;refundDue=0;snapshot();return {cost:-amount,expenditureType:"landscaping"};
        });
        context.registerAction("picnic-table-settings",function(e){var a=e.args;
            if(!ready||["allowNauseaOnly","allowGuestTransit","allowStaffTransit"].indexOf(a.key)<0||typeof a.value!=="boolean")
                return {error:1,errorTitle:"Picnic Table Settings",errorMessage:"Invalid setting."};
            if(!canConfigure(e.player))return {error:1,errorTitle:"Picnic Table Settings",errorMessage:"Park properties permission is required."};
            return {cost:0};
        },function(e){flushEvents();return changeSetting(e.args);});
        if(multiplayer())hydrate(storage.get("multiplayerV1",null));
        else {storage.set("multiplayerV1",null);if(!initialise())return;}
        if(typeof ui!=="undefined")ui.registerMenuItem("Picnic Table Settings",openSettings);
        lastView=currentView();
        context.setInterval(function(){
            if(multiplayer()){refreshSettings();return;}
            var view=currentView();if(view!==lastView){fitView(view);lastView=view;}
        },100);
        context.subscribe("action.query",function(e){
            if(!ready)return;
            onQuery(e);
        });
        // 액션 알림은 멀티에서 읽기 전용이다. 실제 지도 변경은 다음 공유 틱 또는 서버의 즉시 처리 액션으로 넘긴다.
        context.subscribe("action.execute",function(e){
            if(!ready||e.result.error)return;
            if(!multiplayer()){onExecute(e);return;}
            rememberBannerPreview(e);
            if(e.isClientOnly||(e.args.flags&96)||e.action.indexOf("picnic-table-")===0)return;
            if(!/^(peeppickup|largesceneryplace|largesceneryremove|footpathplace|footpathlayoutplace|footpathremove|footpathadditionremove|footpathadditionplace|clearscenery|tilemodify|smallsceneryplace|smallsceneryremove)$/.test(e.action))return;
            events.push(JSON.parse(JSON.stringify({action:e.action,args:e.args,result:e.result,walls:placementWalls,path:pathPlacement})));
            placementWalls=null;pathPlacement=null;snapshot();requestFlush();
        });
        context.subscribe("interval.tick",function(){
            if(!ready)return;
            if(multiplayer()){sharedClock();flushEvents();}else ticks++;
            if(ticks%40===0)reconcile();traffic();staffTraffic();if(ticks%40===0)save();snapshot();
        });
        context.subscribe("map.resize",function(a){
            if(!ready)return;if(!multiplayer()){resizeMap(a);return;}
            events.push({kind:"resize",args:JSON.parse(JSON.stringify(a))});snapshot();requestFlush();
        });
        context.subscribe("map.save",function(){if(ready){sharedClock();dirty=true;save();snapshot();}});
        // 싱글 공원을 열어 두고 방을 만든 경우도 첫 참가자가 목록을 받기 전에 같은 준비를 거친다.
        context.subscribe("network.authenticate",function(e){if(network.mode==="server"&&!prepareHostObjects())e.cancel=true;});
        if(multiplayer()){
            prepareHostObjects();
            requestRefund();if(events.length)requestFlush();
        }
    }
    return {main:main,fitView:fitView};
}());
registerPlugin({name:"Picnic Table",version:"1.0.1",authors:["UsurperG"],type:"remote",licence:"MIT",
    targetApiVersion:124,main:PicnicTable.main});
