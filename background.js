/* Include ////////////////////////////////////////////////////*/

try
{
    importScripts( '/js/include.js', '/js/lz-string.js' );
}
catch( e )
{
    console.error( e );
}

/* Background worker ////////////////////////////////////////////*/

// All read book numbers
// Key: string book number
// Value: int book state, see STATE_READ
let g_ReadBooks = {};

// Basic book data such as name or image
// Get updated only in occasion that plugin come into contact with such info
// Key: string book number
// Value: Doujinshi object
let g_BookDb = {};

chrome.action.onClicked.addListener( ( tab ) => 
{
    chrome.runtime.openOptionsPage();
} );

chrome.runtime.onInstalled.addListener( () =>
{

} );

chrome.runtime.onSuspend.addListener( () =>
{
    // This never called somehow
    console.log( "Suspending event page" );
    SaveDatabase();
} );

// We dont know when chrome will unload our background task, so save quickly
const SAVE_INTERVAL = 4;
function OnUpdateFunction()
{
    SaveDatabase(); // Check check dirty flag inside
    setTimeout( OnUpdateFunction, SAVE_INTERVAL * 1000 ); // Recall this after some time
}

chrome.runtime.onMessage.addListener( _OnMessage );

function _OnMessage( request, sender, sendResponse )
{
    //console.log( "onMessage ", request, sender.tab ? "from a content script:" + sender.tab.url : "from the extension" );

    // Note: As chrome background worker can be put into sleep (unload)
    // Most API will need to wait for DB to load first if message is sent from child content script just wake the worker
    if( request.cmd === "setbook" )
    {
        _WriteBookStateFromRequestAsync( request );
    }
    else if( request.cmd == "getbook" )
    {
        _GetBookStateAsync( () => sendResponse( { books: g_ReadBooks } ) );
        return true;
    }
    else if( request.cmd == "getfav" )
    {
        LoadFavorites( ( succeed, reason ) => sendResponse( { succeed, reason } ) );
        return true; // This is async request, it took long
    }
    else if( request.cmd == "getmissinginfo" )
    {
        LoadMissingInfo( ( succeed, reason ) => sendResponse( { succeed, reason } ) );
        return true; // This is async request, it took long
    }
    else if( request.cmd == "getbookinfo" )
    {
        GetBookInfoAsync( request.id, ( bookInfo ) => sendResponse( { bookInfo } ) );
        return true;
    }
    else if( request.cmd == "save" )
    {
        g_BookStateDirty = true;
        g_DbStateDirty = true;
        SaveDatabase();
    }
    else if( request.cmd == "bookinfohint" )
    {
        _SaveBookInfoFromRequestAsync( request );
    }
    else if( request.cmd == "wipe" )
    {
        g_ReadBooks = {};
        g_BookDb = {};
        chrome.storage.local.clear();
        chrome.storage.sync.clear();
        SaveDatabase( true );
    }
    else if( request.cmd == "dump" )
    {
        _GetBookStateAsync( () => sendResponse( { books: g_ReadBooks, db: g_BookDb } ) );
        return true; // This is async request, it took long
    }
    else if( request.cmd == "importDump" )
    {
        _GetBookStateAsync( () => 
        {
            MergeObject( g_ReadBooks, request.books );
            MergeObject( g_BookDb, request.db );
            SaveDatabase( true );
        } );
        return true; // This is async request, it took long
    }
}

async function _WriteBookStateFromRequestAsync( request )
{
    await WaitForDbToLoad();
    if( request.info != null )
        SetBookInfo( request.info );
    SetCoverState( request.id, request.state, request.force );
}

async function _GetBookStateAsync( callback )
{
    await WaitForDbToLoad();
    callback();
}

async function _SaveBookInfoFromRequestAsync( request )
{
    await WaitForDbToLoad();
    if( request.info != null )
    {
        // Only write if we have seen this book in state
        let bookInfo = request.info;
        let state = g_ReadBooks[bookInfo.id];
        if( state != null && state > 0 )
            SetBookInfo( request.info );
    }
}

let g_DatabaseLoaded = 0;
function InitDatabase()
{
    if( g_DatabaseLoaded != 0 )
        return;

    g_DatabaseLoaded++;
    let OnLoadBookState = function ( save ) 
    {
        g_DatabaseLoaded++;
        if( save.books == null ) return;

        // Use merge
        console.log( "InitDatabase OnLoadBookState called" );
        MergeObject( g_ReadBooks, save.books );
        //console.log( 'InitDatabase books: ', Object.keys( g_ReadBooks ).length );
    };

    console.log( "Issue InitDatabase" );
    SyncGetPartitioned( "books", OnLoadBookState ); // Migrate from 1.0.x, try in sync storage first
    SyncGetPartitioned( "books", OnLoadBookState, "local" ); // Then local for 1.1.x

    SyncGetPartitioned( "bookdb",
        function ( save )
        {
            g_DatabaseLoaded++;
            if( save.bookdb == null ) return;
            g_BookDb = save.bookdb;
            //console.log( 'InitDatabase bookdb: ', Object.keys( g_BookDb ).length );
        }, "local" );
}

async function WaitForDbToLoad()
{
    // Have to wait for DB to load
    while( g_DatabaseLoaded < 4 )
    {
        console.log( "Stall to wait for g_DatabaseLoaded" );
        await sleep( 50 );
    }
}

async function _WaitForDbToLoadAndResponseAsync( callback )
{
    await WaitForDbToLoad();
    callback();
}


let g_BookStateDirty = false;
let g_DbStateDirty = false;

function SaveDatabase( force )
{
    if( force || g_BookStateDirty )
    {
        SyncStorePartitioned( "books", g_ReadBooks, "local" ); // 1.1.x now save to local for unlimited storage
        console.log( "SaveDatabase ran" );
    }

    if( force || g_DbStateDirty )
        SyncStorePartitioned( "bookdb", g_BookDb, "local" );

    g_BookStateDirty = false;
    g_DbStateDirty = false;
}

function SetCoverState( id, targetState, force )
{
    if( targetState === undefined )
        targetState = STATE_READ;

    let state = g_ReadBooks[id];
    if( force || _CanBookStateTranslateFrom( state, targetState ) ) // Write only if state translation is allowed
    {
        console.log( `Set book state ${id} from ${state} => ${targetState}` );
        g_ReadBooks[id] = targetState;
        g_BookStateDirty = true;
    }
}

function _CanBookStateTranslateFrom( from, to )
{
    if( from === undefined )
        return true; // If first state is blank, then it can turn into any

    // TOREAD is special state, it is actually has priority lower then READ (1) but since we cannot have value under 1
    // It is hacked for state transition here
    // It can turn into any state higher than 0
    if( from === STATE_TOREAD && to > 0 )
        return true;

    // Else, generic rule, state must be higher in number only
    return to > from;
}

function SetBookInfo( bookInfo )
{
    // bookInfo object must have id, name field
    if( bookInfo == null || bookInfo.id == null || bookInfo.name == null )
    {
        console.error( "SetBookInfo passes invalid argument bookInfo", bookInfo );
        return;
    }

    console.log( "save book info for", bookInfo.id );
    g_BookDb[bookInfo.id] = bookInfo;
    g_DbStateDirty = true;
}

// Request book db info, search cache or fire API.
// callback with Doujinshi object
async function GetBookInfoAsync( id, callback )
{
    await WaitForDbToLoad();

    // Cache hit
    if( g_BookDb[id] !== undefined )
    {
        callback( g_BookDb[id] );
        return;
    }

    // Cache miss: ask the official API v2. Result is cached via SetBookInfo.
    let info = await FetchBookInfoForIdAsync( id );
    if( info != null )
    {
        if( info.name !== undefined && info.name !== "" )
            SetBookInfo( info );
        callback( info );
    }
    else
    {
        callback( undefined );
    }
}

InitDatabase();
OnUpdateFunction(); // This will fire initial save cycle chain

/* Helper for storage partitioning //////////////////////////////////*/

function _MakeStoreSegmentName( key, index )
{
    return key + "_" + index;
}

function SyncStorePartitioned( key, objectToStore, storageApi )
{
    let i = 0;
    let segmentName = "";
    let storage = {};
    let str = JSON.stringify( objectToStore );

    if( storageApi === "local" )
        storageApi = chrome.storage.local;
    else
        storageApi = chrome.storage.sync;

    // Technical note: if string contains a lot of escape character, re-json it will produce more escape character
    // Better gzip that
    str = LZString.compressToBase64( str );
    const LIMIT = storageApi.QUOTA_BYTES_PER_ITEM - key.length - 16; // Reserve 16 byte for safer margin

    while( str.length > 0 )
    {
        segmentName = _MakeStoreSegmentName( key, i );
        let thisCycle = str.length;
        if( thisCycle > LIMIT )
            thisCycle = LIMIT;
        storage[segmentName] = str.substr( 0, thisCycle );
        str = str.substring( thisCycle, str.length ); // Next part
        i++;
    }

    // As how the fetching logic will work in reverse
    // Also make sure that next i+1 chunk remain saved as empty string to know that this is terminal
    // This is also required if new saving data size is shrinking from previous (has fewer chunk count)
    segmentName = _MakeStoreSegmentName( key, i );
    storage[segmentName] = "";

    // Store all chunks
    storageApi.set( storage );
}

function SyncGetPartitioned( key, callback, storageApi )
{
    if( storageApi === "local" )
        storageApi = chrome.storage.local;
    else
        storageApi = chrome.storage.sync;

    _SyncGetPartitionedInternal( key, 0, "", callback, storageApi );
}

function _SyncGetPartitionedInternal( key, index, str, callback, storageApi )
{
    let segmentName = _MakeStoreSegmentName( key, index );
    storageApi.get( segmentName, function ( elems )
    {
        let data = elems[segmentName];
        if( data === undefined || data === "" ) // Found terminal
        {
            try
            {
                str = LZString.decompressFromBase64( str );

                // Send combined result
                // But return it as same format of which storage would do
                let obj = {};
                obj[key] = JSON.parse( str );
                callback( obj );
            }
            catch( error )
            {
                console.log( "Error in parsing data from storage", key, error );
                callback( undefined );
            }
        }
        else
        {
            // Deeper!
            _SyncGetPartitionedInternal( key, index + 1, str + data, callback, storageApi );
        }
    } );
}

/* Fetching favorite (official API v2) ////////////////////////////////////////*/

let g_FavAdded = 0;
let g_CdnThumbBase = undefined; // Cached thumbnail CDN base URL, e.g. "https://t1.nhentai.net/"

// CDN server list comes from /api/v2/cdn (no auth). API responses carry relative
// image paths like "galleries/123/thumb.webp" that must be prefixed with a server.
async function _GetCdnThumbBase()
{
    if( g_CdnThumbBase !== undefined )
        return g_CdnThumbBase;

    try
    {
        let response = await fetch( "https://nhentai.net/api/v2/cdn" );
        if( response.status === 200 )
        {
            let json = await response.json();
            let servers = json.thumb_servers;
            if( servers != null && servers.length > 0 )
            {
                g_CdnThumbBase = servers[0].endsWith( "/" ) ? servers[0] : servers[0] + "/";
                return g_CdnThumbBase;
            }
        }
        console.error( `Error while loading CDN config (Code ${response.status})` );
    }
    catch( error )
    {
        console.error( "Error while loading CDN config", error );
    }

    g_CdnThumbBase = "https://t1.nhentai.net/"; // Fallback
    return g_CdnThumbBase;
}

// Entry point (settings "Fetch your favorite" button). Reads the saved API key,
// then walks every page of GET /api/v2/favorites.
let g_FavKeepAlive = null;
function _StartFavKeepAlive()
{
    if( g_FavKeepAlive != null )
        return;
    // MV3 SWs can be killed mid-walk; a 20s API ping resets the idle timer
    g_FavKeepAlive = setInterval( () => chrome.runtime.getPlatformInfo( () => {} ), 20000 );
    console.log( "Favorites keep-alive started" );
}
function _StopFavKeepAlive()
{
    if( g_FavKeepAlive != null )
    {
        clearInterval( g_FavKeepAlive );
        g_FavKeepAlive = null;
        console.log( "Favorites keep-alive stopped" );
    }
}

function LoadFavorites( callback )
{
    g_FavAdded = 0;

    chrome.storage.local.get( { nhApiKey: "", favCheckpoint: null }, ( elems ) =>
    {
        let key = elems.nhApiKey;
        if( key == null || key.trim() === "" )
        {
            callback( false, "no API key saved. Open the extension settings and paste an nhentai API key (nhentai.net, account settings, API keys)." );
            return;
        }

        // Resume an interrupted walk from the last checkpoint (younger than 15 min)
        let startPage = 1;
        let cp = elems.favCheckpoint;
        if( cp != null && cp.page > 1 && Date.now() - cp.ts < 15 * 60 * 1000 )
        {
            startPage = cp.page;
            g_FavAdded = cp.added || 0;
            console.log( `Resuming favorites walk from checkpoint page ${ startPage } (${ g_FavAdded } books already added)` );
        }

        _StartFavKeepAlive();
        const done = ( succeed, reason ) =>
        {
            _StopFavKeepAlive();
            if( succeed )
                chrome.storage.local.remove( "favCheckpoint" );
            callback( succeed, reason );
        };
        _LoadFavoritePageAsync( startPage, key.trim(), done );
    } );
}

/// Load one page of favorites from API v2 into storage, then recurse to the next page
async function _LoadFavoritePageAsync( pageNumber, key, callback, retries = 0 )
{
    let target = "https://nhentai.net/api/v2/favorites?page=" + pageNumber;
    console.log( "Fetch", target );

    let response;
    try
    {
        response = await fetch( target, { headers: { Authorization: "Key " + key } } );
    }
    catch( error )
    {
        console.error( "Error while loading favorites page " + pageNumber, error );
        callback( false, `network error on page ${pageNumber} after ${g_FavAdded} books (${error}).` );
        return;
    }

    if( response.status === 401 || response.status === 403 )
    {
        callback( false, `HTTP ${response.status} on page ${pageNumber} after ${g_FavAdded} books (API key rejected, or Cloudflare challenge hit the API request).` );
        return;
    }
    if( response.status === 429 )
    {
        // Back off and retry the same page instead of aborting the whole walk
        if( retries < 6 )
        {
            let retryAfter = parseInt( response.headers.get( "retry-after" ) || "0", 10 );
            let waitMs = retryAfter > 0 ? retryAfter * 1000 : ( 20 + retries * 20 ) * 1000;
            console.log( `Rate limited on page ${pageNumber}, retrying in ${ Math.round( waitMs / 1000 ) }s (attempt ${ retries + 1 } of 6)` );
            await sleep( waitMs );
            return _LoadFavoritePageAsync( pageNumber, key, callback, retries + 1 );
        }
        callback( false, `rate limited (429) on page ${pageNumber} after ${g_FavAdded} books even after ${ retries } retries. Wait a few minutes and retry.` );
        return;
    }
    if( response.status !== 200 )
    {
        callback( false, `HTTP ${response.status}: ${response.statusText} on page ${pageNumber} after ${g_FavAdded} books.` );
        return;
    }

    let json;
    try
    {
        json = await response.json();
    }
    catch( error )
    {
        callback( false, `invalid JSON on page ${pageNumber} after ${g_FavAdded} books (Cloudflare challenge?).` );
        return;
    }

    let books = json.result || [];
    if( pageNumber === 1 )
        console.log( `Favorites: ${json.total} total in ${json.num_pages} pages` );

    let thumbBase = await _GetCdnThumbBase();
    books.forEach( ( item ) =>
    {
        g_FavAdded++;
        let image = thumbBase + item.thumbnail;
        let name = item.english_title || item.japanese_title || "";
        let book = new Doujinshi( String( item.id ), image, name );
        SetBookInfo( book );
        SetCoverState( book.id, STATE_FAV );
    } );

    if( pageNumber < json.num_pages )
    {
        chrome.storage.local.set( { favCheckpoint: { page: pageNumber + 1, ts: Date.now(), added: g_FavAdded } } );
        await sleep( 2500 ); // API allows ~25 requests/min (429 + Retry-After: 60 beyond that)
        _LoadFavoritePageAsync( pageNumber + 1, key, callback );
    }
    else
    {
        console.log( `Favorites done: ${g_FavAdded} books` );
        callback( true, g_FavAdded );
    }
}

/* Fetch book info API ////////////////////////////*/

// This will fetch only one next missing item (due to background script can be terminated)
// Caller will need to keep calling to fill all data
async function LoadMissingInfo( callback )
{
    // DB is needed to know what info are missing
    await WaitForDbToLoad();

    // For each id in registered book, see if info is available in g_BookDb
    // g_BookDb is object so use for-let
    for( let id in g_ReadBooks )
    {
        if( g_BookDb[id] == null ) // null or undefined, has no info for that ID
        {
            let idInt = parseInt( id );
            if( idInt == null || idInt <= 0 ) continue;

            let info = await FetchBookInfoForIdAsync( id );
            if( info != null )
            {
                SetBookInfo( info );
                callback( true, id ); // This ID is done
                break;
            }
        }
    }

    // If we can reach this, no more to fetch
    callback( true, null );
}

/// Load book info from the official API v2 (no auth required).
/// v1 endpoint /api/gallery/{id} is dead since the 2026 redesign (403 "Use new API").
async function FetchBookInfoForIdAsync( id )
{
    let response;
    try
    {
        response = await fetch( `https://nhentai.net/api/v2/galleries/${id}` );
    }
    catch( error )
    {
        console.error( `Error while loading FetchBookInfoForId (${error})` );
        let info = new Doujinshi();
        info.id = id;
        info.name = "** ERROR FETCH FAILED ** (network error, not retried)";
        return info; // Dummy so LoadMissingInfo marks the ID and the UI loop can finish
    }

    if( response.status === 200 )
    {
        let json = await response.json();
        let bookInfo = await _ExtractBookInfoFromJsonApiAsync( json );
        return bookInfo;
    }
    else if( response.status === 404 ) // In case of not found, return dummy error bookinfo to not let this ID run again
    {
        let info = new Doujinshi();
        info.id = id;
        info.name = "** ERROR NOT FOUND ** (Book might have removed from NH)";
        return info;
    }
    else
    {
        let errorMsg = `${ response.status }: ${ response.statusText }`;
        console.error( `Error while loading FetchBookInfoForId (${ errorMsg })` );
        let info = new Doujinshi();
        info.id = id;
        info.name = response.status === 429 || response.status >= 500
            ? "** ERROR TEMPORARY ** (rate limited or server error, not retried)"
            : `** ERROR FETCH FAILED ** (HTTP ${ errorMsg }, not retried)`;
        return info; // Dummy so LoadMissingInfo marks the ID and the UI loop can finish
    }
}

// Returns Doujinshi (book info) object from API v2 gallery detail JSON
async function _ExtractBookInfoFromJsonApiAsync( json )
{
    try {
        let info = new Doujinshi();
        info.id = String( json.id );
        info.name = json.title != null ? ( json.title.english || json.title.pretty || json.title.japanese || "" ) : "";
        // Thumbnail path is relative ("galleries/123/thumb.jpg"); prefix with CDN server
        if( json.thumbnail != null && json.thumbnail.path != null )
            info.image = ( await _GetCdnThumbBase() ) + json.thumbnail.path;
        else
            info.image = "";
        // Tags are ignored for now
        return info;
    } catch (error) {
        return null;
    }
}

/*
let g_doujinshis = []; // User's favorite doujinshis
let g_tagsCount = {}; // In all favorite doujinshi, number of occurance for each tags
let g_blacklistTags = [];
let g_doujinshiDebug = {};
let g_suggestedDoujinshi = undefined;
var loadingCallback = undefined;
var doujinshiCallback = undefined;
var settingsDoujinshiCallback = undefined;
var settingsDebugCallback = undefined;

function SetLoadingCallback( callbackTags, callbackDoujinshi )
{
    loadingCallback = callbackTags;
    doujinshiCallback = callbackDoujinshi;
}

function SetSettingsCallback( callbackDoujinshi, callbackDebug )
{
    settingsDoujinshiCallback = callbackDoujinshi;
    settingsDebugCallback = callbackDebug;
}

function CheckForUpdates()
{
    let http = new XMLHttpRequest();
    http.onreadystatechange = function ()
    {
        if( this.readyState === 4 )
        {
            if( this.status === 200 )
            {
                if( this.responseText.includes( '<span class="count">' ) )
                {
                    let match = /<span class="count">\(([0-9]+)\)<\/span>/.exec( this.responseText );
                    let doujinshiCount = parseInt( match[1] );
                    let responseText = this.responseText;
                    chrome.storage.sync.get( {
                        doujinshiCount: 0
                    }, function ( elems )
                    {
                        if( doujinshiCount !== elems.doujinshiCount )
                        {
                            g_doujinshis = [];
                            g_tagsCount = {};
                            g_doujinshiDebug = {};
                            LoadBlacklistedTags( responseText );
                            LoadFavoritePage( 1 );
                        }
                    } );
                }
            }
            else
            {
                console.error( "Error while loading doujinshi count (Code " + this.status + ")." );
            }
        }
    };
    http.open( "GET", "https://nhentai.net/favorites/", true );
    http.send();
}

function LoadBlacklistedTags( html )
{
    g_blacklistTags = JSON.parse( /blacklisted_tags: (\[[^\]]*\])/.exec( html )[1] );
}

function GetRandomDoujinshi( url, callback )
{
    let http = new XMLHttpRequest();
    http.onreadystatechange = function ()
    {
        if( this.readyState === 4 )
        {
            if( this.status === 200 )
            {
                let match = /\?q=[^&]+&amp;page=([0-9]+)" class="last">/.exec( this.responseText );
                let maxPage = parseInt( match[1] );
                GetRandomDoujinshiFromPage( url + "&page=" + ( Math.floor( Math.random() * maxPage ) + 1 ), callback );
            }
            else
            {
                console.error( "Error while loading page " + url + " (Code " + this.status + ")." );
            }
        }
    };
    http.open( "GET", url, true );
    http.send();
}

/// Get a random doujinshi from a page
function GetRandomDoujinshiFromPage( url, callback )
{
    let http = new XMLHttpRequest();
    http.onreadystatechange = function ()
    {
        if( this.readyState === 4 )
        {
            if( this.status === 200 )
            {
                let doujinshis = GetDoujinshisFromHtml( this.responseText );
                GetRandomDoujinshiFromList( doujinshis, 0, callback, true );
            }
            else
            {
                console.error( "Error while loading page " + url + " (Code " + this.status + ")." );
            }
        }
    };
    http.open( "GET", url, true );
    http.send();
}

function GetRandomDoujinshiFromList( doujinshis, nbTries, callback, strictSearch )
{
    currDoujinshi = doujinshis[Math.floor( Math.random() * doujinshis.length )];
    CheckDoujinshiValid( currDoujinshi, function ()
    {
        g_suggestedDoujinshi = currDoujinshi;
        callback( g_suggestedDoujinshi, strictSearch );
    }, function ()
    {
        chrome.storage.sync.get( {
            requestsDelay: 500,
            strictSearch: true,
            nbTriesBeforeDefault: 10,
            defaultSearch: false,
            nbTriesBeforeFail: 10
        }, function ( elems )
        {
            let maxNbOfTries = 0;
            if( elems.strictSearch )
            {
                maxNbOfTries = elems.nbTriesBeforeDefault;
            }
            if( !elems.defaultSearch )
            {
                maxNbOfTries += elems.nbTriesBeforeFail;
            }
            if( nbTries >= maxNbOfTries )
            {
                callback( undefined );
            }
            else
            {
                setTimeout( function ()
                {
                    if( elems.strictSearch && nbTries < elems.nbTriesBeforeDefault )
                    {
                        GetRandomDoujinshiFromList( doujinshis, nbTries + 1, callback, true );
                    }
                    else
                    {
                        GetRandomDoujinshiFromList( doujinshis, nbTries + 1, callback, false );
                    }
                }, elems.requestsDelay );
            }
        } );
    }, strictSearch );
}

/// Check if a doujinshi contains the right tags
function CheckDoujinshiValid( doujinshi, callbackSuccess, callbackFailure, strictSearch )
{
    let http = new XMLHttpRequest();
    http.onreadystatechange = function ()
    {
        if( this.readyState === 4 )
        {
            if( this.status === 200 )
            {
                LoadTagsInternal( 0, "", function ( tags )
                {
                    let isError = false;
                    let httpTags = JSON.parse( http.responseText ).tags;
                    for( let i = 0; i < httpTags.length; i++ )
                    {
                        let elem = httpTags[i];
                        if( ( strictSearch && elem.type == "tag" && !Object.keys( tags ).includes( 'tag/' + elem.name ) ) ||
                            ( !strictSearch && g_blacklistTags.includes( elem.id ) ) )
                        {
                            callbackFailure();
                            isError = true;
                            return;
                        }
                    }
                    if( !isError )
                    {
                        callbackSuccess();
                    }
                } );
            }
            else
            {
                console.error( "Error while loading doujinshi " + doujinshi.id + " (Code " + this.status + ")." );
            }
        }
    };
    http.open( "GET", "https://nhentai.net/api/gallery/" + + doujinshi.id, true );
    http.send();
}

/// Check all doujinshi and get their tags to store them
function StoreTags( index )
{ // We wait 500 ms before checking each page so the API doesn't return a 50X error
    chrome.storage.sync.get( {
        requestsDelay: 500
    }, function ( elems )
    {
        setTimeout( function ()
        {
            let id = g_doujinshis[index].id;
            let http = new XMLHttpRequest();
            http.onreadystatechange = function ()
            {
                if( this.readyState === 4 )
                {
                    if( this.status === 200 )
                    {
                        let httpTags = JSON.parse( this.responseText ).tags;
                        for( let i = 0; i < httpTags.length; i++ )
                        {
                            let elem = httpTags[i];
                            if( g_blacklistTags.includes( elem.id ) )
                            { // Ignore tags that were blacklisted
                                continue;
                            }
                            let tag = new Tag( elem.id, elem.name, elem.type );
                            let tagId = elem.type + "/" + elem.name;
                            if( g_tagsCount[tagId] === undefined )
                            {
                                g_tagsCount[tagId] = 1;
                                g_doujinshiDebug[tag.id] = [tag, g_doujinshis[index]];
                            }
                            else
                            {
                                g_tagsCount[tagId]++;
                                if( !g_doujinshiDebug[tag.id].includes( g_doujinshis[index] ) )
                                {
                                    g_doujinshiDebug[tag.id].push( g_doujinshis[index] );
                                }
                            }
                        }
                        try
                        {
                            if( settingsDebugCallback !== undefined )
                            {
                                settingsDebugCallback( g_doujinshiDebug );
                            }
                        } catch( _ ) { } // Dead object
                        try
                        {
                            if( loadingCallback !== undefined )
                            {
                                loadingCallback( GetTagsCount() );
                            }
                        } catch( _ ) { } // Dead object
                        if( index + 1 < g_doujinshis.length )
                        {
                            StoreTags( index + 1 );
                        }
                        else
                        {
                            StoreTagsName();
                            try
                            {
                                if( loadingCallback !== undefined )
                                {
                                    loadingCallback( -1 );
                                }
                            } catch( _ ) { } // Dead object
                        }
                    }
                    else
                    {
                        console.error( "Error while loading doujinshi page " + doujinshiId + " (Code " + this.status + ")." );
                    }
                }
            };
            http.open( "GET", "https://nhentai.net/api/gallery/" + id, true );
            http.send();
        }, elems.requestsDelay );
    } );
}

function LoadTagsInternal( index, str, callback )
{
    chrome.storage.sync.get( ['tags' + index], function ( elems )
    {
        if( elems['tags' + index] === undefined )
        {
            callback( JSON.parse( str ) );
        }
        else
        {
            LoadTagsInternal( index + 1, str + elems['tags' + index], callback );
        }
    } );
}

/// Store tags into storage, making sure it doesn't mess with QUOTA_BYTES_PER_ITEM
function StoreTagsName()
{
    CleanTagsInternal( 0, function ()
    {
        let i = 0;
        let storage = {};
        let str = JSON.stringify( g_tagsCount );
        while( str.length > chrome.storage.sync.QUOTA_BYTES_PER_ITEM / 2 )
        {
            storage["tags" + i] = str.substr( 0, chrome.storage.sync.QUOTA_BYTES_PER_ITEM / 2 );
            str = str.substring( chrome.storage.sync.QUOTA_BYTES_PER_ITEM / 2, str.length );
            i++;
        }
        storage["tags" + i] = str;
        chrome.storage.sync.set( storage );
    } );
}

function CleanTagsInternal( index, callback )
{
    chrome.storage.sync.get( ['tags' + index], function ( elems )
    {
        if( elems['tags' + index] === undefined )
        {
            callback();
        }
        else
        {
            let storage = {};
            storage["tags" + index] = "";
            chrome.storage.sync.set( storage );
            CleanTagsInternal( index + 1, callback );
        }
    } );
}

function GetTagsCount()
{
    let items = Object.keys( g_tagsCount ).map( function ( key )
    {
        return [key, g_tagsCount[key]];
    } );
    items = items.filter( function ( e ) { return e[0].split( '/' )[0] == "tag"; } );
    return items.length;
}

function GetTags( callback )
{
    LoadTagsInternal( 0, "", function ( tags )
    {
        callback( tags );
    } );
}

function GetSuggestion()
{
    return g_suggestedDoujinshi;
}

function GetDoujinshiDebug()
{
    return g_doujinshiDebug;
}




*/