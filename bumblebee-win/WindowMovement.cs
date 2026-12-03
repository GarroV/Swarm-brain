using System.Windows;
using System.Windows.Input;
using System.Windows.Controls;
namespace BumblebeeWin;

internal static class WindowMovement
{
    public static void Attach(Window window, Border handle, Action click, Action moved)
    {
        Point start = default, origin = default;
        bool pressed = false, dragging = false;
        handle.MouseLeftButtonDown += (_, e) =>
        {
            start = handle.PointToScreen(e.GetPosition(handle));
            origin = new(window.Left, window.Top);
            pressed = true; dragging = false; handle.CaptureMouse(); e.Handled = true;
        };
        handle.MouseMove += (_, e) =>
        {
            if (!pressed || e.LeftButton != MouseButtonState.Pressed) return;
            var point = handle.PointToScreen(e.GetPosition(handle));
            var source = PresentationSource.FromVisual(window);
            var scale = source?.CompositionTarget?.TransformFromDevice ?? System.Windows.Media.Matrix.Identity;
            var offset = scale.Transform(new Vector(point.X - start.X, point.Y - start.Y));
            if (offset.Length >= 4) dragging = true;
            if (dragging) { window.Left = origin.X + offset.X; window.Top = origin.Y + offset.Y; }
        };
        handle.MouseLeftButtonUp += (_, e) =>
        {
            if (!pressed) return;
            pressed = false; handle.ReleaseMouseCapture();
            if (dragging) { Clamp(window); moved(); } else click();
            e.Handled = true;
        };
    }
    public static void Clamp(Window w)
    {
        w.Left = Math.Clamp(w.Left, SystemParameters.VirtualScreenLeft,
            Math.Max(SystemParameters.VirtualScreenLeft, SystemParameters.VirtualScreenLeft + SystemParameters.VirtualScreenWidth - w.Width));
        w.Top = Math.Clamp(w.Top, SystemParameters.VirtualScreenTop,
            Math.Max(SystemParameters.VirtualScreenTop, SystemParameters.VirtualScreenTop + SystemParameters.VirtualScreenHeight - w.Height));
    }
}
