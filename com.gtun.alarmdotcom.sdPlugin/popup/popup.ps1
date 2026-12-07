# Popup host for the Alarm.com Stream Deck plugin (Windows only).
#
# Long-running mode (used by the plugin): reads one JSON message per line from stdin:
#   {"cmd":"show","xaml":"<Window ...>","timeoutMs":10000,"position":"bottom-right","margin":24}
#                                                              show (replacing any open popup)
#   {"cmd":"close"}                                            close the popup
# and writes "shown" / "closed" lines to stdout. Exits when stdin closes.
#
# Preview mode (for development): render a XAML window to a PNG without showing it.
#   powershell -STA -File popup.ps1 -RenderXaml in.xaml -OutPng out.png
param([string]$RenderXaml, [string]$OutPng)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8

if ($RenderXaml) {
	$win = [Windows.Markup.XamlReader]::Parse([IO.File]::ReadAllText($RenderXaml, [Text.Encoding]::UTF8))
	$content = $win.Content
	$win.Content = $null
	$content.Measure([Windows.Size]::new([double]::PositiveInfinity, [double]::PositiveInfinity))
	$content.Arrange([Windows.Rect]::new($content.DesiredSize))
	$content.UpdateLayout()
	$scale = 2
	$bmp = [Windows.Media.Imaging.RenderTargetBitmap]::new(
		[int]($content.ActualWidth * $scale), [int]($content.ActualHeight * $scale), 96 * $scale, 96 * $scale,
		[Windows.Media.PixelFormats]::Pbgra32)
	$bmp.Render($content)
	$enc = [Windows.Media.Imaging.PngBitmapEncoder]::new()
	$enc.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bmp))
	$fs = [IO.File]::Create($OutPng)
	$enc.Save($fs)
	$fs.Close()
	return
}

$script:win = $null
$script:closeTimer = $null

function Send([string]$line) {
	[Console]::Out.WriteLine($line)
	[Console]::Out.Flush()
}

function Close-Popup {
	if ($script:closeTimer) { $script:closeTimer.Stop(); $script:closeTimer = $null }
	if ($script:win) {
		$w = $script:win
		$script:win = $null
		$w.Close()
	}
}

function Show-Popup($msg) {
	Close-Popup
	$w = [Windows.Markup.XamlReader]::Parse([string]$msg.xaml)
	$w.Topmost = $true
	$w.ShowInTaskbar = $false
	$w.ShowActivated = $true

	# Where on the primary screen's work area: "<top|middle|bottom>-<left|center|right>" or "center".
	$parts = ([string]$msg.position).ToLowerInvariant() -split '-'
	if ($parts.Count -eq 1 -and $parts[0] -eq 'center') { $parts = @('middle', 'center') }
	if ($parts.Count -ne 2) { $parts = @('top', 'right') }
	$script:placeV = $parts[0]
	$script:placeH = $parts[1]
	$script:placeMargin = if ($null -ne $msg.margin) { [double]$msg.margin } else { 24 }

	$w.Add_Loaded({
		$wa = [Windows.SystemParameters]::WorkArea
		$m = $script:placeMargin
		$this.Left = switch ($script:placeH) {
			'left' { $wa.Left + $m }
			'center' { $wa.Left + ($wa.Width - $this.ActualWidth) / 2 }
			default { $wa.Right - $this.ActualWidth - $m }
		}
		$this.Top = switch ($script:placeV) {
			'middle' { $wa.Top + ($wa.Height - $this.ActualHeight) / 2 }
			'bottom' { $wa.Bottom - $this.ActualHeight - $m }
			default { $wa.Top + $m }
		}
		$this.Activate() | Out-Null
		$this.Focus() | Out-Null
	})
	$w.Add_KeyDown({ if ($_.Key -eq [Windows.Input.Key]::Escape) { Close-Popup } })
	$w.Add_MouseLeftButtonUp({ Close-Popup })
	$w.Add_Closed({
		if ($script:win -eq $this) { $script:win = $null }
		Send 'closed'
	})

	$script:win = $w
	$ms = [int]($msg.timeoutMs)
	if ($ms -gt 0) {
		$t = [Windows.Threading.DispatcherTimer]::new()
		$t.Interval = [TimeSpan]::FromMilliseconds($ms)
		$t.Add_Tick({ Close-Popup })
		$script:closeTimer = $t
		$t.Start()
	}
	$w.Show()
	Send 'shown'
}

# Read stdin on a background thread. ([Console]::In.ReadLineAsync() is synchronous in Windows
# PowerShell, so calling it on the UI thread freezes the popup until the next message arrives.)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using System.Threading;
public static class StdinLines {
	public static readonly ConcurrentQueue<string> Queue = new ConcurrentQueue<string>();
	public static volatile bool Eof;
	[DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
	// Esc works even when Windows refuses to give the popup keyboard focus; the key still reaches other apps.
	public static bool EscDown() { return (GetAsyncKeyState(0x1B) & 0x8000) != 0; }
	public static void Start() {
		var t = new Thread(() => {
			var r = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
			string line;
			while ((line = r.ReadLine()) != null) Queue.Enqueue(line);
			Eof = true;
		});
		t.IsBackground = true;
		t.Start();
	}
}
'@
[StdinLines]::Start()

$poll = [Windows.Threading.DispatcherTimer]::new()
$poll.Interval = [TimeSpan]::FromMilliseconds(50)
$poll.Add_Tick({
	if ($script:win -and [StdinLines]::EscDown()) { Close-Popup }
	$line = $null
	while ([StdinLines]::Queue.TryDequeue([ref]$line)) {
		if (-not $line.Trim()) { continue }
		try {
			$msg = $line | ConvertFrom-Json
			switch ($msg.cmd) {
				'show' { Show-Popup $msg }
				'close' { Close-Popup }
			}
		} catch {
			Send ("error " + ($_.Exception.Message -replace '\s+', ' '))
		}
	}
	if ([StdinLines]::Eof -and [StdinLines]::Queue.IsEmpty) {
		Close-Popup
		[Windows.Threading.Dispatcher]::CurrentDispatcher.InvokeShutdown()
	}
})
$poll.Start()
Send 'ready'
[Windows.Threading.Dispatcher]::Run()
