# DSLR bridge for the photobooth.
#
# The booth page runs in a browser, which cannot control a DSLR over USB.
# digiCamControl can, but browsers are not allowed to read its answers. This
# script sits between them on the booth laptop and answers only the booth's
# own web address (-Site). It listens on this laptop only, not on the network.
#
#   powershell -ExecutionPolicy Bypass -File dslr-bridge.ps1 -Site https://your-booth-address
#
# Keep the window open during the event. Press Ctrl+C to stop.

param(
    [Parameter(Mandatory = $true)][string]$Site,
    [int]$Port = 5599,
    [string]$DigiCam = 'http://127.0.0.1:5513',
    [int]$PhotoTimeoutSeconds = 15
)

$ErrorActionPreference = 'Stop'
$Site = $Site.TrimEnd('/')
$DigiCam = $DigiCam.TrimEnd('/')

# Returns @{ Bytes; Text } from digiCamControl, or throws when it does not answer.
function Invoke-DigiCam([string]$PathAndQuery, [int]$TimeoutMs = 5000) {
    $request = [Net.HttpWebRequest]::Create("$DigiCam$PathAndQuery")
    $request.Proxy = $null
    $request.Timeout = $TimeoutMs
    $request.ReadWriteTimeout = $TimeoutMs
    $response = $request.GetResponse()

    try {
        $buffer = New-Object IO.MemoryStream
        $response.GetResponseStream().CopyTo($buffer)
        $bytes = $buffer.ToArray()

        return @{ Bytes = $bytes; Text = [Text.Encoding]::UTF8.GetString($bytes).Trim() }
    } finally {
        $response.Close()
    }
}

function Send-Bytes($Context, [int]$Status, [string]$Type, [byte[]]$Bytes) {
    $Context.Response.StatusCode = $Status
    $Context.Response.ContentType = $Type
    $Context.Response.ContentLength64 = $Bytes.Length
    $Context.Response.OutputStream.Write($Bytes, 0, $Bytes.Length)
}

function Send-Json($Context, [int]$Status, $Data) {
    Send-Bytes $Context $Status 'application/json' ([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json $Data -Compress -Depth 5)))
}

function Test-Jpeg([byte[]]$Bytes) {
    return $Bytes.Length -gt 3 -and $Bytes[0] -eq 0xFF -and $Bytes[1] -eq 0xD8
}

function Get-CameraError {
    try {
        $cameras = (Invoke-DigiCam '/?slc=list&param1=cameras').Text
    } catch {
        return 'no-app'
    }

    # With web commands switched off, digiCamControl answers with its own web page (or nothing).
    if ($cameras -match '<') { return 'no-commands' }
    if ($cameras -eq '' -or $cameras -eq 'OK') { return 'no-camera' }

    return $null
}

# The camera settings the booth may read and change, by digiCamControl name.
$SettingNames = 'mode', 'iso', 'shutterspeed', 'aperture', 'exposurecompensation', 'whitebalance', 'focusmode', 'compressionsetting'

# digiCamControl answers OK for "nothing", and puts error messages in the answer itself.
function Test-SettingText([string]$Text) {
    return $Text -ne '' -and $Text -ne 'OK' -and $Text -notmatch '<|^Unknow|^Object reference|Exception'
}

function Get-CameraSettings {
    foreach ($name in $SettingNames) {
        $value = (Invoke-DigiCam "/?slc=get&param1=$name").Text
        $options = (Invoke-DigiCam "/?slc=list&param1=$name").Text -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { Test-SettingText $_ }

        if (Test-SettingText $value) {
            @{ name = $name; value = $value; options = [string[]]@($options) }
        }
    }
}

function Send-CameraSettings($Context) {
    Send-Json $Context 200 @{ settings = @(Get-CameraSettings) }
}

function Set-CameraSetting($Context) {
    $query = @{}
    foreach ($pair in $Context.Request.Url.Query.TrimStart('?') -split '&') {
        $key, $text = $pair -split '=', 2
        $query[$key] = [Uri]::UnescapeDataString("$text")
    }

    # Only known settings, and never "|", which would start a second command.
    if ($SettingNames -notcontains $query['name'] -or -not $query['value'] -or $query['value'].Contains('|')) {
        Send-Json $Context 422 @{ error = 'not-accepted' }
        return
    }

    $answer = (Invoke-DigiCam "/?slc=set&param1=$($query['name'])&param2=$([Uri]::EscapeDataString($query['value']))").Text
    if ($answer -ne 'OK') { Send-Json $Context 422 @{ error = 'not-accepted' }; return }

    # One change can move others (the mode decides which values exist), so all are read again.
    Start-Sleep -Milliseconds 400
    Send-CameraSettings $Context
}

function Get-LastPhotoName {
    return (Invoke-DigiCam '/?slc=get&param1=lastcaptured').Text
}

function Send-Photo($Context) {
    $problem = Get-CameraError
    if ($problem) { Send-Json $Context 503 @{ error = $problem }; return }

    $before = Get-LastPhotoName
    [void](Invoke-DigiCam '/?CMD=LiveView_Capture')
    $deadline = (Get-Date).AddSeconds($PhotoTimeoutSeconds)

    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Milliseconds 100
        $name = Get-LastPhotoName

        if ($name -eq '-' -or $name -eq '' -or $name -eq $before) { continue }
        if ($name -notmatch '\.jpe?g$') { Send-Json $Context 422 @{ error = 'not-jpeg' }; return }

        # The name appears a moment before the file is ready to be read.
        try { $photo = (Invoke-DigiCam "/image/$([Uri]::EscapeDataString($name))" 10000).Bytes } catch { continue }

        if (Test-Jpeg $photo) {
            Send-Bytes $Context 200 'image/jpeg' $photo
            Write-Host "$(Get-Date -Format HH:mm:ss)  Photo $name"
            return
        }
    }

    Send-Json $Context 504 @{ error = 'no-photo' }
}

function Invoke-Route($Context) {
    $request = $Context.Request
    $response = $Context.Response
    $response.Headers.Add('Vary', 'Origin')
    $response.Headers.Add('Cache-Control', 'no-store')

    # Other websites open on this laptop must not be able to use the camera.
    if ($request.Headers['Origin'] -ne $Site) {
        Send-Json $Context 403 @{ error = 'wrong-site' }
        Write-Host "Refused '$($request.Headers['Origin'])': this bridge was started for $Site"
        return
    }

    $response.Headers.Add('Access-Control-Allow-Origin', $Site)

    if ($request.HttpMethod -eq 'OPTIONS') {
        $response.Headers.Add('Access-Control-Allow-Methods', 'GET, POST')
        $response.Headers.Add('Access-Control-Allow-Private-Network', 'true')
        $response.StatusCode = 204
        return
    }

    switch ("$($request.HttpMethod) $($request.Url.AbsolutePath)") {
        'GET /status' {
            $problem = Get-CameraError
            $camera = @{ id = ''; name = '' }

            if (-not $problem) {
                $camera.id = (Invoke-DigiCam '/?slc=get&param1=camera').Text
                $name = (Invoke-DigiCam '/?slc=get&param1=property.devicename').Text
                if (Test-SettingText $name) { $camera.name = $name }
            }

            Send-Json $Context 200 @{ ready = ($null -eq $problem); error = $problem; camera = $camera }
        }
        'POST /live/start' {
            [void](Invoke-DigiCam '/?CMD=LiveViewWnd_Show')
            Start-Sleep -Milliseconds 500
            [void](Invoke-DigiCam '/?CMD=All_Minimize')
            Send-Json $Context 200 @{ ok = $true }
        }
        'POST /live/stop' {
            [void](Invoke-DigiCam '/?CMD=LiveViewWnd_Hide')
            Send-Json $Context 200 @{ ok = $true }
        }
        'GET /live.jpg' {
            $frame = (Invoke-DigiCam '/liveview.jpg' 2000).Bytes
            if (Test-Jpeg $frame) { Send-Bytes $Context 200 'image/jpeg' $frame } else { Send-Json $Context 503 @{ error = 'no-live-view' } }
        }
        'GET /settings' {
            $problem = Get-CameraError
            if ($problem) { Send-Json $Context 503 @{ error = $problem } } else { Send-CameraSettings $Context }
        }
        'POST /settings' { Set-CameraSetting $Context }
        'POST /capture' { Send-Photo $Context }
        default { Send-Json $Context 404 @{ error = 'not-found' } }
    }
}

$listener = New-Object Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Prefixes.Add("http://127.0.0.1:$Port/")
$listener.Start()

Write-Host "DSLR bridge is running for $Site"
Write-Host 'Keep this window open. Press Ctrl+C to stop.'

$problem = Get-CameraError
if ($problem -eq 'no-app') { Write-Host 'digiCamControl is not answering. Open it and switch on its web server.' }
if ($problem -eq 'no-commands') { Write-Host 'digiCamControl does not accept commands yet. Allow web server commands in its settings.' }
if ($problem -eq 'no-camera') { Write-Host 'No DSLR found yet. Connect it by USB and switch it on.' }

try {
    while ($listener.IsListening) {
        $pending = $listener.GetContextAsync()

        # Short waits, so Ctrl+C works while nothing is happening.
        while (-not $pending.Wait(250)) { }

        $context = $pending.Result

        try {
            Invoke-Route $context
        } catch {
            try { Send-Json $context 502 @{ error = 'no-app' } } catch { }
        } finally {
            try { $context.Response.Close() } catch { }
        }
    }
} finally {
    $listener.Close()
}
