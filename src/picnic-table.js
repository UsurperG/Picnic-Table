// The scenery window handles placement and rotation; native benches handle seating.
var PicnicTable = (function () {
    "use strict";
    // Park settings take precedence for nausea-only seating and through traffic.
    var settings={allowNauseaOnly:false,allowGuestTransit:false,allowStaffTransit:false};
    var IDS = {
        marker:"custom.scenery_large.picnic_table4", seat:"rct2.footpath_item.bench1",
        access:"rct2.footpath_banner.bn1", surface:"openrct2.footpath_surface.invisible",
        railings:"openrct2.footpath_railings.invisible"
    };
    var TYPES={marker:"large_scenery",seat:"footpath_addition",access:"banner",surface:"footpath_surface",railings:"footpath_railings"};
    var ALLOCATOR="custom.footpath_banner.picnic_access_network";
    // Keep the first four styles in save order so existing parks retain the right tables.
    var VARIANTS=[IDS.marker,"custom.scenery_large.picnic_table4_round","custom.scenery_large.picnic_table4_beach","custom.scenery_large.picnic_table4_log",
        "custom.scenery_large.picnic_table4_plastic","custom.scenery_large.picnic_table4_space","custom.scenery_large.picnic_table4_stone","custom.scenery_large.picnic_table4_medieval"];
    // The release tool derives this ID from the artwork and object definitions so older installs can receive updated network assets.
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
        // Group tables and entrances by tile; keep separate heights in the same entry to avoid duplicate lookups.
        staffCells={};
        function add(p){var k=p.x+":"+p.y,cell=staffCells[k];
            if(!cell)cell=staffCells[k]={x:p.x,y:p.y,heights:[]};
            if(cell.heights.indexOf(p.z)<0)cell.heights.push(p.z);
        }
        tables.forEach(function(t){add(t);(t.entries||[]).forEach(add);});
    }
    function nearbyStaff(){
        // Look up staff on the affected tile and at the matching height rather than scanning the park.
        var people={};
        Object.keys(staffCells).forEach(function(k){var cell=staffCells[k];
            map.getAllEntitiesOnTile("staff",{x:cell.x*32,y:cell.y*32}).forEach(function(s){
                if(s.type==="staff"&&cell.heights.some(function(z){return Math.abs(s.z-z)<8;}))people[s.id]=s;
            });
        });
        // Track active staff detours and cleaning returns by ID after they leave the tile.
        [staffRoutes,staffCleaning].forEach(function(records){Object.keys(records).forEach(function(id){
            if(people[id])return;
            var s=map.getEntity(Number(id));
            if(s&&s.type==="staff")people[id]=s;
            else {delete staffRoutes[id];delete staffCleaning[id];delete staffSafe[id];}
        });});
        Object.keys(staffSafe).forEach(function(id){if(!people[id])delete staffSafe[id];});
        // Use the same processing order on every client, regardless of saved entity order.
        return Object.keys(people).map(Number).sort(function(a,b){return a-b;}).map(function(id){return people[id];});
    }
    function multiplayer(){return network.mode!=="none";}
    // Apply follow-up edits in the same tick but outside read-only callbacks.
    function internalAction(name,args,callback){
        if(!multiplayer()){context.executeAction(name,args,callback);return;}
        var result=null;
        context.executeAction(name,args,function(r){result=r;});
        if(!result)throw new Error("Picnic Table: internal action did not complete synchronously.");
        if(callback)callback(result);
    }
    // Use the shared park tick so camera angle and local timers cannot desync remaining waits.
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
    // Save reservations, return routes, cleaning routes, and pending construction events for late joiners.
    // Update the storage object in place rather than writing settings to disk every tick.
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
    // Only the server can request internal updates; park options also allow players with park settings permission.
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
    // Use native objects for access control so clients do not need host-only files later.
    function submitGuard(g,k){
        if(network.mode!=="server")return;
        context.executeAction("picnic-table-guard",{key:k||guardKey(g)});
    }
    // Reclaim preview sign IDs before allocating real ones to keep numbering consistent across clients.
    // Preview state is local to each view and is never saved as real seating.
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
            // Index previews already visible when the plugin reloads.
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
            // Migrate access signs saved during placement by older multiplayer versions to the native definition.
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
        // Unload only unused legacy definitions so the placement menu does not show duplicates.
        objectManager.getAllObjects("large_scenery").forEach(function(o){
            if(objects.alternates[o.index]!==undefined&&!used[o.index]){objectManager.unload(o.identifier);delete objects.alternates[o.index];}
        });
    }
    function prepareHostObjects(){
        if(network.mode!=="server"||hostPrepared)return true;
        var research=park.research,before={stage:research.stage,progress:research.progress};
        // Prepare objects before the first connection negotiates its object list; do not reload with clients connected.
        if(!loadObjects()){console.log("Picnic Table: install all table .parkobj files and restart OpenRCT2.");return false;}
        hostPrepared=true;context.executeAction("picnic-table-init",{research:before});return true;
    }
    // The two seat sprites have different heights, so apply view-specific offsets without changing the logical seats.
    // In the left-facing sprite, move the lower two guests one pixel right and one down.
    var VIEW_SEATS=[[[12,13],[12,21],[26,13],[26,20]],[[14,25],[22,25],[12,12],[21,12]],
        [[26,20],[26,13],[12,21],[12,13]],[[21,12],[12,12],[22,25],[14,25]]];
    // Allow through traffic only on existing paths; off-path seats must not become shortcuts.
    function guestPassage(t){return settings.allowGuestTransit&&!t.offPath;}
    // Keep the storage key stable when the display name changes.
    function loadSettings(){
        var saved=context.getParkStorage("Picnic Table 4").get("settingsV1",{})||{};
        Object.keys(settings).forEach(function(k){if(typeof saved[k]==="boolean")settings[k]=saved[k];});
    }
    // Use a game action for settings changes so signs and saved values update safely while paused.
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
    // Index seated guests and staff by tile to avoid scanning full lists for each table.
    function reindexTables(){
        tableByKey={};tablesByCell={};
        tables.forEach(function(t){tableByKey[key(t)]=t;var cell=t.x+":"+t.y;(tablesByCell[cell]||(tablesByCell[cell]=[])).push(t);});
        reindexStaffCells();
    }
    // Update tracked coordinates after the engine moves elements during a map resize or shift.
    // Keep seat IDs and reservations; discard cropped records and cached routes.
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
        // Migrate legacy seats to native benches before removing them from the placement list.
        var previous=objectManager.getAllObjects("footpath_addition").filter(function(o){return o.identifier==="custom.footpath_item.picnic_seat";})[0];
        objects.previousSeat=previous?previous.index:null;
        var oldNative=objectManager.getAllObjects("footpath_addition").filter(function(o){return o.identifier==="rct2tt.footpath_item.medbench";})[0];
        objects.oldNativeSeat=oldNative?oldNative.index:null;
        // Keep legacy internal objects available for save migration, not in the menu.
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
    // A hidden transparent path alone does not identify a picnic-table seat.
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
    // Clear leftover hidden and seat markers when a real path replaces a transparent seat path.
    // Repair only tiles with confirmed picnic furniture and seats; leave other hidden paths intact.
    function repairConvertedPath(t,ghost){
        var p=parts(t,ghost);if(ghost||!p.marker||!p.base)return p;
        var converted=seatAddition(p.base)&&p.base.additionStatus===SEAT_STATUS;
        var reveal=p.base.isHidden&&p.base.surfaceObject!==objects.surface&&(converted||p.seat||t.offPath);
        if(converted){p.base.addition=null;p.base.additionStatus=255;dirty=true;}
        if(reveal){
            p.base.isHidden=false;dirty=true;
            // Unhiding can reorder tile elements. Look up the element again.
            return parts(t,ghost);
        }
        return p;
    }
    function flatGround(p,z){return p&&p.baseZ===z&&p.slope===0&&p.waterHeight<=z&&p.hasOwnership;}
    // Accept full floors and foundation blocks for support, not roofs or walls.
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
    // Off-path tables require an adjacent regular path at the same height.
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
    // Open railings only when both the table and its adjoining path are above ground.
    // Ground-level tables keep seat access without extending the path surface.
    function elevatedEntries(t){
        var ground=parts(t,false).ground;
        if(!t.offPath||!ground||ground.baseZ>=t.z)return [];
        return groundEntries(t).filter(function(n){var ground=parts(n,false).ground;return ground&&ground.baseZ<n.z;});
    }
    // Open only the path edge at the elevated table's height.
    // Record only edges this plugin opens so removal restores the previous layout.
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
            // If a real path replaces the table tile, keep its new connection.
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
        // The API can report sittingIdle while walking; distinguish it from the one-frame idle pose.
        return animation.indexOf("sitting")===0&&(animation!=="sittingIdle"||g.animationLength===g.getAnimationSpriteIds("sittingIdle",0).length);
    }
    function hasFood(g){return g.items.some(function(i){return FOOD.test(i.type.replace(/_/g,""));});}
    // Remove legacy lying-down state once so frozen guests and custom appearances do not persist in saves.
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
        // Restore only this plugin's old appearance slots; leave other mods alone.
        objectManager.getAllObjects("peep_animations").forEach(function(o){
            if(o.identifier!=="custom.peep_animations.picnic_rest_guests")return;
            try{if(objectManager.load("rct2.peep_animations.guest",o.index))return;}
            catch(error){}
            console.log("Picnic Table: could not restore the default guest animations.");
        });
        dirty=true;
    }
    // Remove old helper seats on normal benches only when both their marker and transparent surface match.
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

    // Remove obsolete food elements from loaded parks once, then hide their compatibility objects from the menu.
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
        // Undo the view rotation before assigning seat IDs so all four directions use the same layout.
        for(var i=0;i<((4-t.rotation)&3);i++){var old=x;x=y;y=32-old;}
        return {x:x,y:y};
    }
    function seatSlot(g,t){
        var seat=seatings[g.id];if(seat&&seat.table===key(t))return seat.slot;
        var p=localSeat(g,t);return (p.x<16?0:2)+(p.y<16?0:1);
    }
    // Append the transparent seat path after the original path to preserve its connections and appearance.
    function ensureSeat(t,ghost){
        var p=repairConvertedPath(t,ghost);
        var support=p.base?-1:supportIndex(t,p);
        if(!p.marker||(!p.base&&!(t.offPath&&support>=0))){t.seatReady=false;return;}
        // Draw the tabletop between the back and front guests without moving the actual seats.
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
        // Native benches handle sitting without a separate indestructible flag.
        p.seat.addition=objects.seat;p.seat.additionStatus=SEAT_STATUS;
        // Group visible furniture under one selectable object and hide the path parts that provide bench behavior.
        p.seat.isAdditionGhost=ghost;p.seat.isAdditionBroken=!!t.seatBlocked;
        if(!p.seat.isHidden)p.seat.isHidden=true;
        t.seatReady=true;
    }
    function removeOwned(t,predicate){
        var tile=map.getTile(t.x,t.y);
        // Unhiding can insert or remove a marker before the element; find its new index afterward.
        for(var i=tile.numElements-1;i>=0;i--){var p=tile.getElement(i);if(!predicate(p))continue;
            if(p.isHidden){
                var identity={type:p.type,z:p.baseZ,object:p.object,sequence:p.type==="large_scenery"?p.sequence:null,direction:p.direction,ghost:p.isGhost,surface:p.surfaceObject,railings:p.railingsObject,addition:p.addition,status:p.additionStatus};
                p.isHidden=false;
                // Use stable properties to find the selected element again after unhiding changes its flags.
                for(var j=tile.numElements-1;j>=0;j--){var fresh=tile.getElement(j);
                    if(fresh.type===identity.type&&fresh.baseZ===identity.z&&fresh.object===identity.object&&(identity.sequence===null||fresh.sequence===identity.sequence)&&fresh.direction===identity.direction&&fresh.isGhost===identity.ghost&&fresh.surfaceObject===identity.surface&&fresh.railingsObject===identity.railings&&
                        (identity.type!=="footpath"||(fresh.addition===identity.addition&&fresh.additionStatus===identity.status))){tile.removeElement(j);break;}
                }
                i=tile.numElements;continue;
            }tile.removeElement(i);
        }
    }
    // Recover each piece's placement height by its sequence so stacked tables stay separate.
    function furnitureAt(p,t){return isFurniture(p)&&p.sequence>=0&&p.sequence<ROOT_LIFTS.length&&p.baseZ-ROOT_LIFTS[p.sequence]===t.z;}
    function clearFurniture(t,ghost){
        removeOwned(t,function(p){return p.isGhost===ghost&&(furnitureAt(p,t)||(isLegacyMarker(p)&&p.baseZ===t.z+loadedLift));});
    }
    function newMarker(t,ghost){
        ghost=!!ghost;var tile=map.getTile(t.x,t.y),object=objects.markers[t.variant||0];
        // Keep the old ID for save compatibility; migrate only the matching map pieces to the current definition.
        tile.elements.forEach(function(p){if(p.type==="large_scenery"&&p.object!==object&&p.isGhost===ghost&&furnitureVariant(p.object)===(t.variant||0)&&p.baseZ===t.z+ROOT_LIFTS[p.sequence])p.object=object;});
        for(var sequence=0;sequence<ROOT_LIFTS.length;sequence++){
            var found=tile.elements.filter(function(p){return p.type==="large_scenery"&&p.object===object&&p.sequence===sequence&&p.isGhost===ghost&&p.baseZ===t.z+ROOT_LIFTS[sequence];})[0];
            if(!found){
                var index=tile.numElements;tile.insertElement(index);found=tile.getElement(index);
                found.type="large_scenery";found.object=object;found.sequence=sequence;found.direction=t.rotation;
                found.baseZ=t.z+ROOT_LIFTS[sequence];found.occupiedQuadrants=0;
                found.primaryColour=0;found.secondaryColour=0;found.tertiaryColour=0;found.isGhost=ghost;
            }
            // Keep the rear chairs above the minimum draw height so they are not hidden by the path.
            found.clearanceZ=found.baseZ+(sequence===1?8:4);
            if(found.isHidden)found.isHidden=false;
        }
    }

    // Restore edges blocked by older releases once, separately from edges opened by this version.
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
        // Replace legacy seats with native benches while preserving hidden, broken, and preview state.
        function migrateSeat(p){
            if(p.type!=="footpath")return;
            var privateSeat=typeof objects.previousSeat==="number"&&p.addition===objects.previousSeat;
            var nativeSeat=typeof objects.oldNativeSeat==="number"&&p.addition===objects.oldNativeSeat;
            if(!privateSeat&&!(nativeSeat&&seatPath(p))){if(nativeSeat)nativeSeatUsed=true;return;}
            var status=p.additionStatus,broken=p.isAdditionBroken,ghost=p.isAdditionGhost;
            p.addition=objects.seat;p.additionStatus=status;p.isAdditionBroken=broken;p.isAdditionGhost=ghost;dirty=true;
        }
        // Migrate old tabletop heights by tile origin and piece order so stacked tables are unaffected.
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
                    // Remove signs placed with the old blank banner entry to free their slots.
                    unusedLegacySigns.push({x:x*32,y:y*32,z:p.baseZ,direction:p.direction,flags:32});
                }
            });
        }
        var seen={};tables.forEach(function(t){if(!seen[key(t)]||t.variant!==undefined)seen[key(t)]=t;});tables=Object.keys(seen).map(function(k){return seen[k];});
        reindexTables();
        // Migrate old scenery markers and visible path pieces to one selectable object with the same appearance.
        // Replace broken legacy tables with the standard model and migrate their seats to native wooden benches.
        tables.forEach(function(t){removeOwned(t,function(p){return isLegacyMarker(p)||(isOldDamage(p)&&!p.isGhost&&furnitureAt(p,t));});newMarker(t);ensureSeat(t,false);});
        var stillUsed={};Object.keys(oldDamageTiles).forEach(function(k){var t=oldDamageTiles[k];map.getTile(t.x,t.y).elements.forEach(function(p){if(isOldDamage(p))stillUsed[p.object]=true;});});
        if(multiplayer()||typeof ui==="undefined"||!ui.tool)LEGACY_DAMAGED.forEach(function(id,i){var index=(objects.legacyDamaged||[])[i];if(typeof index==="number"&&!stillUsed[index]){objectManager.unload(id);objects.legacyDamaged[i]=null;}});
        unusedLegacySigns.forEach(function(args){internalAction("bannerremove",args);});
        if(objects.legacySeat!==null){objectManager.unload("custom.footpath_item.picnic_table4");objects.legacySeat=null;}
        if(objects.legacyAccess!==null){objectManager.unload("custom.footpath_banner.picnic_access");objects.legacyAccess=null;}
        var restoreOldPose=!context.getParkStorage("Picnic Table 4").get("nativeBenchPose",false);
        tables.forEach(function(t){ensureSeat(t,false);if(restoreOldPose)restoreNativePose(t);alignSeats(t);});
        if(typeof objects.previousSeat==="number"||typeof objects.oldNativeSeat==="number"||oldLayout){
            // Clean up legacy seats at editor map edges before unloading unreferenced objects.
            function border(x,y){var tile=map.getTile(x,y);tile.elements.forEach(migrateSeat);migrateLayers(tile);}
            for(var x=0;x<map.size.x;x++){border(x,0);border(x,map.size.y-1);}
            for(var y=1;y<map.size.y-1;y++){border(0,y);border(map.size.x-1,y);}
        }
        if(typeof objects.previousSeat==="number"){objectManager.unload("custom.footpath_item.picnic_seat");objects.previousSeat=null;}
        // Unload auto-loaded MEDBENCH only when it has no references; preserve benches placed by players.
        if(typeof objects.oldNativeSeat==="number"&&!nativeSeatUsed)objectManager.unload("rct2tt.footpath_item.medbench");
        objects.oldNativeSeat=null;
        context.getParkStorage("Picnic Table 4").set("depthLayoutV1",true);
        loadRenderers();
        dirty=true;
    }
    function loadRenderers(){
        // Compatibility objects are only needed while opening old parks; hide duplicates after migration.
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
    // Insert access control immediately after its path in the element stack, including when paths overlap vertically.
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
    // Use invisible no-entry signs to divert through traffic without altering the path itself.
    function syncGuards(){
        var occupied={},desired={};tables.forEach(function(t){occupied[key(t)]=true;t.entries=[];});
        tables.forEach(function(t){
            var elements=parts(t,false),base=elements.base,path=base||elements.seat;
            if(t.offPath){
                t.entries=groundEntries(t);
                // Open railings for seating access only; do not route passersby into dead-end tables.
                elevatedEntries(t).forEach(function(n){desired[guardKey(n)]={x:n.x,y:n.y,z:n.z,direction:n.direction,offPathEntry:true};});
            }
            if(!path)return;
            for(var d=0;d<4;d++){
                var n={x:t.x+DELTAS[d][0],y:t.y+DELTAS[d][1],z:t.z,direction:(d+2)&3};
                if(!valid(n))continue;
                // Block both directions between tables so neither becomes an access path to the other.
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
        // Through traffic on regular paths does not open off-path entrances or the edges between tables.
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
    // Preview cleanup must not touch real tables, staff routes, or saved state.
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
                    // If a tile becomes a queue or slope, stand guests up before clearing its furniture and seats.
                    returnOccupants(t);
                    if(!internalInterrupts[key(t)])invalid.push(t);
                    dirty=true;return false;
                }
                t.rotation=p.marker.direction;newMarker(t,ghost);ensureSeat(t,ghost);return true;
            });}
            tables=update(tables,false);
            reindexTables();
            syncPathLinks();
            // Keep the engine's preview at its original height; add a separate copy for drawing.
            reconcilePreviews();
            syncGuards();
        }finally{busy=false;}
        invalid.forEach(function(t){interruptTable(t,function(){cleanupTable(t);save();});});
    }

    // Both variants allow rest and meals; the selected release rule controls nausea-only seating.
    function seatPurpose(g){return g.energy<=50||((g.hunger<128||g.happiness<128)&&hasFood(g))||(settings.allowNauseaOnly&&g.nausea>170);}
    function wantsSeat(g){return g.isInPark&&!g.getFlag("leavingPark")&&!g.getFlag("positionFrozen")&&
        seatPurpose(g);}
    function sendTo(g,t){g.destination={x:t.x*32+16,y:t.y*32+16};}
    function sameTile(g,t){return Math.floor(g.x/32)===t.x&&Math.floor(g.y/32)===t.y&&g.z===t.z;}
    function exitFor(g,t){return (t.entries||[]).filter(function(e){var n=tableByKey[key(e)];return !n||guestPassage(n);}).sort(function(a,b){return Math.abs(g.x-a.x*32-16)+Math.abs(g.y-a.y*32-16)-Math.abs(g.x-b.x*32-16)-Math.abs(g.y-b.y*32-16);})[0];}
    // Distinguish the entrance, center, and bench approach; pacing on the same spot does not count as progress.
    function visitProgress(g,t,v){
        if(ticks-v.start>480)return false;
        var phase=g.animation.indexOf("sitting")===0?2:sameTile(g,t)?1:0;
        var goal=phase===2?g.destination:{x:t.x*32+16,y:t.y*32+16},distance=Math.abs(g.x-goal.x)+Math.abs(g.y-goal.y);
        if(v.phase!==phase){v.phase=phase;v.best=distance;v.progress=ticks;}
        else if(distance+2<=v.best){v.best=distance;v.progress=ticks;}
        return ticks-v.progress<=160;
    }
    // Delay failed reservations before trying again; guests already on a path can resume walking there.
    function cancelVisit(g,t){
        delete visits[g.id];seatCooldown[g.id]=ticks+640;
        if(sameTile(g,t))beginReturn(g,t);
        else if(g.animation==="walking"&&Math.floor(g.destination.x/32)===t.x&&Math.floor(g.destination.y/32)===t.y){
            var entry=(t.entries||[]).filter(function(e){return sameTile(g,e);})[0];if(entry)sendTo(g,entry);
        }
    }
    // Migrate old scaled coordinates first; alignSeats applies the current offsets.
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
    // Match the four seats to the bench artwork; the leftmost guest needs one extra pixel to the right.
    function currentView(){return !multiplayer()&&typeof ui!=="undefined"?ui.mainViewport.rotation:0;}
    function alignSeats(t,view,people){
        if(multiplayer())view=0;else if(view===undefined)view=currentView();
        // Use the same seat positions for every style and leave walking guests alone.
        (people||guests(t)).forEach(function(g){
            var dx=g.x-t.x*32,dy=g.y-t.y*32,seat=seatings[g.id];
            // Keep the seat through the end-of-meal frame even if it briefly reports a walking stride.
            if(g.animation.indexOf("sitting")!==0||(!(seat&&seat.table===key(t))&&!actuallySeated(g)))return;
            if(!seat||seat.table!==key(t)){
                // If the animation starts during approach, wait until the guest reaches the bench position.
                var native=localSeat(g,t);
                if([7,8,10,12,22,24,25,26].indexOf(native.x)<0||[11,12,13,19,20,21].indexOf(native.y)<0)return;
                seat={table:key(t),slot:seatSlot(g,t)};seatings[g.id]=seat;dirty=true;
            }
            // Raise the guest by one screen pixel to match the furniture offset.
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
    // Find a short same-height detour without changing staff patrol areas or assignments.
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
    // Keep the cleaning job and patrol area intact; allow entry only to tables with litter.
    function canCleanTable(s,t){return s.staffType==="handyman"&&(s.orders&1)&&
        (s.patrolArea.contains({x:t.x*32,y:t.y*32})||s.patrolArea.tiles.length===0);}
    function staffCleanup(s,here,occupied){
        if(s.staffType!=="handyman")return false;
        var work=staffCleaning[s.id],t=work&&tableByKey[work.table];
        // Do not replace destinations for jobs already underway, such as watering or emptying bins.
        if(s.animation!=="walking"&&s.animation!=="staffSweep"){if(work)delete staffCleaning[s.id];return false;}
        if(work){
            if(!t||Math.abs(s.z-t.z)>=8||Math.abs(s.x-t.x*32-16)+Math.abs(s.y-t.y*32-16)>128){delete staffCleaning[s.id];return false;}
            // Finish the sweeping motion and return to the center of the path even after the litter disappears.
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
        // Check for new nearby litter every four ticks, but take over a job already started inside a table immediately.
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
    // Check the next tile first; return staff to the previous safe spot if dragging or mowing put them inside.
    function staffTraffic(){
        if(!tables.length){staffRoutes={};staffSafe={};staffCleaning={};return;}
        nearbyStaff().forEach(function(s){
            var here={x:Math.floor(s.x/32),y:Math.floor(s.y/32),z:s.z};if(!valid(here)||s.animation==="hanging"||s.animation==="drowning")return;
            var occupied=tableAt(here.x,here.y,here.z),safe=staffSafe[s.id];
            if(staffCleanup(s,here,occupied))return;
            // Process cleaning access and return before applying the general staff traffic setting.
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
            // Without a connected detour, turn back at the safe tile; handymen on grass also avoid tables.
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
    // Emergency returns require a flat, connected walking path, not another table or queue.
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
    // Rotate the scan and cap checks per tick so blocked tables do not force a full map scan.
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
                // Prefer a nearby exit at the same height, falling back to a connected path at another height.
                if(s.radius>16&&s.fallback)s.entry=s.fallback;
                if(s.radius>Math.max(map.size.x,map.size.y)){s.radius=1;s.step=0;s.retry=ticks+160;break;}
            }
        }
    }
    // Use native pickup and cancellation to reset only this guest and set them down on the path.
    // Defer emergency recovery while the player is using a tool or carrying a guest.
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
    // Mark the return complete only after the guest reaches a normal path and starts toward the next tile.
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
            // Move guests back if an invalid movement state takes them across another table's boundary.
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
            // Nudge a turning guest inside the edge only when no path connects there, so the engine can detect the path again.
            // If a guest starts falling after an elevated seat is removed, land them on the adjacent real path.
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
    // Reserve seats for guests seeking rest or food; redirect passersby to connected paths.
    function traffic(){
        // Check new reservations every four ticks; update active approaches, seating, and departures every tick.
        var discoverNew=ticks%4===0;
        Object.keys(seatings).forEach(function(id){var s=seatings[id],g=map.getEntity(Number(id));
            var t=tableByKey[s.table];
            if(!g||g.type!=="guest"||g.animation.indexOf("sitting")!==0||!t||!sameTile(g,t)){
                if(g&&t)beginReturn(g,t);
                delete seatings[id];dirty=true;
            }
        });
        // Count reservations once and apply changes incrementally instead of rescanning guests for every table.
        var reservedCounts={};
        Object.keys(visits).forEach(function(id){var v=visits[id];
            // Reserved guests must use that table's real path entrance, not another table.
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
            // Briefly suppress new seat searches on the tile so native bench logic cannot seat nausea-only passersby.
            var blocked=people.some(function(g){return ((g.nausea>170&&!seatPurpose(g))||seatCooldown[g.id]>ticks||outgoing[g.id])&&!seatings[g.id]&&
                (g.animation==="walking"||g.animation.indexOf("sitting")===0);});
            if(blocked!==!!t.seatBlocked){t.seatBlocked=blocked;var seat=parts(t,false).seat;if(seat)seat.isAdditionBroken=blocked;}
            alignSeats(t,undefined,people);
            // Count seated guests first so loaded parks and missing reservations cannot exceed four seats.
            function sitting(g){return g.animation.indexOf("sitting")===0&&(seatings[g.id]||actuallySeated(g));}
            people.forEach(function(g){if(!sitting(g))return;var v=visits[g.id];
                if(!v||v.table!==k)putVisit(g.id,{table:k,sat:true,start:ticks});
                else {if(v.exiting){v.exiting=false;reservedCounts[k]=(reservedCounts[k]||0)+1;}v.sat=true;}
            });
            people.forEach(function(g){
                if(outgoing[g.id])return;
                var v=visits[g.id];
                if(sitting(g))return;
                // Recreate reservations for guests approaching seats when a park loads, with the same timeout.
                if(!v&&(reservedCounts[k]||0)<4&&!(seatCooldown[g.id]>ticks)){
                    // Guide unclassified walkers toward the center until the next scan so they cannot pass through.
                    if(!discoverNew&&g.animation==="walking"){if(!guestPassage(t))sendTo(g,t);return;}
                    if(wantsSeat(g)){putVisit(g.id,{table:k,sat:false,start:ticks});v=visits[g.id];}
                }
                // Do not replace a valid native bench destination with the table center.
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
                    // Keep one reservation per guest so a table sharing the entrance cannot overwrite their destination.
                    if(v&&v.table!==k)return;
                    if(v&&v.table===k){
                        if(v.sat||v.exiting){dropVisit(g.id);return;}
                        // Cancel the reservation if the guest no longer needs food or rest; nausea alone does not qualify.
                        if(g.animation.indexOf("sitting")!==0)sendTo(g,t);return;
                    }
                    if(discoverNew&&(reservedCounts[k]||0)<4&&g.animation.indexOf("sitting")!==0&&wantsSeat(g)){
                        putVisit(g.id,{table:k,sat:false,start:ticks});sendTo(g,t);
                    }else if(!guestPassage(t)){var dst=g.destination;if(Math.floor(dst.x/32)===t.x&&Math.floor(dst.y/32)===t.y)sendTo(g,e);}
                });
            });
            // Guide guests stranded on flat ground next to legacy tables back to a path at the same height.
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
        // Save exit routes before removing the table record so guests can still reach a real path.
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
        // Use the native bench action to stand seated guests before clearing the visible pieces.
        internalInterrupts[k]=(internalInterrupts[k]||0)+1;
        internalAction("footpathadditionremove",{x:t.x*32,y:t.y*32,z:t.z,flags:40},function(){
            // If the action removes the off-path bench, reveal only the confirmed path for cleanup.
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
    // Replace existing path items only on actual placement; do not preview over an occupied tile.
    function pathItemOccupied(p){return !!p.marker||!!(p.base&&p.base.addition!==null);}
    // Save wall data before scenery placement can remove it; the query phase must not edit the map.
    function rememberPlacementWalls(a,tile){
        placementWalls={key:placementKey(a),walls:tile.elements.filter(function(p){return p.type==="wall";}).map(function(p){
            return {object:p.object,baseZ:p.baseZ,clearanceZ:p.clearanceZ,direction:p.direction,slope:p.slope,
                primaryColour:p.primaryColour,secondaryColour:p.secondaryColour,tertiaryColour:p.tertiaryColour,
                occupiedQuadrants:p.occupiedQuadrants,isGhost:p.isGhost,isHidden:p.isHidden,bannerText:p.bannerText};
        })};
    }
    // Allow walls and fences during placement, then restore only pieces the engine removed.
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
            // Restore all properties before hiding, since hiding can invalidate element references.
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
            // Replace path items on placement, but leave occupied tiles free of previews.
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
        // If auto-height picked ground level, process only the new pieces and preserve the existing lower table.
        if(typeof nativeZ==="number"&&nativeZ!==t.z){
            var tile=map.getTile(t.x,t.y),handled={};
            for(var index=tile.numElements-1;index>=0;index--){var part=tile.getElement(index);
                if(part.type!=="large_scenery"||part.object!==a.object||part.direction!==a.direction||part.isGhost!==ghost)continue;
                var sequence=part.sequence;
                if(sequence<0||sequence>=ROOT_LIFTS.length||part.baseZ!==nativeZ+ROOT_LIFTS[sequence]||handled[sequence])continue;
                handled[sequence]=true;
                // Hide the four original preview pieces so the game can cancel them at the original height.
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
    // Record edges the engine auto-connects to seat paths when a new path is drawn.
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
            // Cursor movement only changes previews; refresh the full state on placement and removal.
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
                    // Removing the path or replacing the path item also clears the table, like a native bench.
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
        // Initialize through a shared action to keep server startup and paused parks in sync.
        context.registerAction("picnic-table-init",hostQuery,function(e){
            if(!ready)initialise();else {loadObjects();flushEvents();retireAllocator();reconcile();retireAlternateMarkers();save();snapshot();}
            // Loading definitions resets native research progress; restore the value recorded before setup.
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
        // Multiplayer action notifications are read-only. Defer edits to the next shared tick or an immediate server action.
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
        // When a single-player park becomes a server, prepare objects before the first client receives the list.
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
