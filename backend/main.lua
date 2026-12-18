local millennium = require("millennium")
local json = require("json")
local logger = require("logger")
local ok_http, http = pcall(require, "http")

local DEFAULT_TARGET = "RUB"
local FREEDOM_RATES_URL = "https://bankffin.kz/api/exchange-rates/getRates"
local FREEDOM_CACHE_TTL_SECONDS = 15 * 60
local FREEDOM_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

local freedom_cache_body = nil
local freedom_cache_expires_at = 0

local function current_target()
    local target = millennium.config.get("target_currency")
    if type(target) ~= "string" or target == "" then
        return DEFAULT_TARGET
    end
    return string.upper(target)
end

local function current_rate_source()
    local source = millennium.config.get("rate_source")
    if source == "freedom_bank" or source == "freedom" then
        return "freedom_bank"
    end
    return "currency_api"
end

--- Read by the webkit module and the settings panel.
function get_settings()
    return json.encode({
        target_currency = current_target(),
        rate_source = current_rate_source(),
    })
end

function set_rate_source(source)
    if type(source) == "table" then
        source = source.source
    end
    if source == "currency_api" or source == "freedom_bank" then
        millennium.config.set("rate_source", source)
        logger:info("Steam Currency Converter: rate source set to " .. source)
    else
        logger:warn("Steam Currency Converter: ignored invalid rate source " .. tostring(source))
    end
    return get_settings()
end

--- Fetches Freedom Bank Kazakhstan exchange rates natively via Millennium's Lua
--- HTTP client to avoid Steam CEF CSP/CORS restrictions, with a short in-memory
--- cache shared across store, community, overlay, and wallet UI.
function get_freedom_bank_rates()
    local now = os.time()
    if freedom_cache_body ~= nil and freedom_cache_expires_at > now then
        return freedom_cache_body
    end

    if not ok_http or type(http) ~= "table" or type(http.get) ~= "function" then
        logger:warn("Steam Currency Converter: Lua http module unavailable")
        return json.encode({ success = false, error = "Lua http module unavailable" })
    end

    local response, err = http.get(FREEDOM_RATES_URL, {
        headers = {
            ["Accept"] = "application/json",
            ["User-Agent"] = FREEDOM_USER_AGENT,
        },
        timeout = 15,
    })

    if not response then
        logger:warn("Steam Currency Converter: Freedom Bank HTTP error: " .. tostring(err))
        return json.encode({ success = false, error = tostring(err or "request failed") })
    end

    if response.status ~= 200 or type(response.body) ~= "string" or response.body == "" then
        logger:warn("Steam Currency Converter: Freedom Bank HTTP status " .. tostring(response.status))
        return json.encode({ success = false, error = "HTTP " .. tostring(response.status) })
    end

    local ok_parse, parsed = pcall(json.decode, response.body)
    if not ok_parse or type(parsed) ~= "table" or parsed.success ~= true or type(parsed.data) ~= "table" then
        logger:warn("Steam Currency Converter: invalid Freedom Bank JSON payload")
        return json.encode({ success = false, error = "invalid Freedom Bank payload" })
    end

    if type(parsed.data.mobile) ~= "table" and type(parsed.data.non_cash) ~= "table" then
        logger:warn("Steam Currency Converter: Freedom Bank payload missing mobile/non_cash rates")
        return json.encode({ success = false, error = "missing rate tables" })
    end

    freedom_cache_body = response.body
    freedom_cache_expires_at = now + FREEDOM_CACHE_TTL_SECONDS
    logger:info("Steam Currency Converter: fetched Freedom Bank rates")
    return freedom_cache_body
end

--- Written by the settings panel. Accepts a 3-letter ISO 4217 code as a bare
--- string or as a table `{ currency = "USD" }`.
function set_target_currency(currency)
    if type(currency) == "table" then
        currency = currency.currency
    end
    if type(currency) == "string" and currency:match("^%a%a%a$") then
        millennium.config.set("target_currency", string.upper(currency))
        logger:info("Steam Currency Converter: target currency set to " .. string.upper(currency))
    else
        logger:warn("Steam Currency Converter: ignored invalid currency " .. tostring(currency))
    end
    return get_settings()
end

local function on_load()
    logger:info("Steam Currency Converter: backend loaded")
    millennium.ready()
end

local function on_unload()
    logger:info("Steam Currency Converter: backend unloaded")
end

local children = [[[^{}]+\{className:[^{}]+,children:]]
local balance = [[\w+\.strAccountBalance]]

local function wallet_patch(pattern)
    local render = [[((window.PLUGIN_LIST&&#{{self}}?.walletHooks?.render)||((value)=>value))]]
    return {
        -- Desktop Steam can render the wallet from sp.js or a split chunk.
        file = [[(?:sp|chunk~[0-9a-f]+)\.js]],
        find = pattern,
        transforms = {{
            match = pattern,
            replace = [[\1]] .. render .. [[(\2)\3]] .. render .. [[(\4)]],
        }},
    }
end

return {
    on_load = on_load,
    on_unload = on_unload,
    patches = {
        {
            -- The split Steam build keeps this service inside the module.
            file = [[chunk~[0-9a-f]+\.js]],
            find = [[["`']UserAccount\.GetClientWalletDetails#1["`'][^{}]*\{ePrivilege:1\}\)\}\w+\.GetClientWalletDetails=\w+]],
            transforms = {{
                match = [[(\w+\.GetClientWalletDetails=)(\w+)]],
                replace = [[\1(window.sccGetClientWalletDetails=\2)]],
            }},
        },
        -- The title bar and account menu share the same wallet component.
        wallet_patch(
            [[(children:)([^{}]*["`']#WalletPendingBalance["`'][^{}]*)(\}\):]] .. children .. [[)(\w+)]]
        ),
        -- Keep the account settings labels and wrap just their balance.
        wallet_patch(
            [[(["`']#UserManagement_WalletBalanceWithPending["`'],]] .. children .. [[)(]] .. balance
                .. [[)(\}\),[^;]+?["`']#UserManagement_WalletBalance["`'],]] .. children .. [[)(]] .. balance .. [[)]]
        ),
    },
}
