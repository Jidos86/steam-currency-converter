local millennium = require("millennium")
local json = require("json")
local logger = require("logger")

local DEFAULT_TARGET = "RUB"

local function current_target()
    local target = millennium.config.get("target_currency")
    if type(target) ~= "string" or target == "" then
        return DEFAULT_TARGET
    end
    return string.upper(target)
end

local function current_wallet_currency()
    local cur = millennium.config.get("wallet_currency")
    if type(cur) == "string" and cur:match("^%a%a%a$") then
        return string.upper(cur)
    end
    return nil
end

--- Read by the webkit module and the settings panel.
function get_settings()
    local source = millennium.config.get("rate_source")
    return json.encode({
        target_currency = current_target(),
        rate_source = source == "freedom_bank" and "freedom_bank" or "currency_api",
        wallet_currency = current_wallet_currency(),
    })
end

--- Stores the Steam client's detected wallet currency so cross-origin webkit
--- pages (such as Beta Community Market and Checkout) don't depend on g_rgWalletInfo.
function set_wallet_currency(currency)
    if type(currency) == "table" then
        currency = currency.currency
    end
    if type(currency) == "string" and currency:match("^%a%a%a$") then
        local upper = string.upper(currency)
        if current_wallet_currency() ~= upper then
            millennium.config.set("wallet_currency", upper)
            logger:info("Steam Currency Converter: wallet currency set to " .. upper)
        end
    end
    return get_settings()
end

function set_rate_source(source)
    if type(source) == "table" then
        source = source.source
    end
    if source == "currency_api" or source == "freedom_bank" then
        millennium.config.set("rate_source", source)
    end
    return get_settings()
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
