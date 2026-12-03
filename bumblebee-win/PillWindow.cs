using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
namespace BumblebeeWin;

public sealed class PillWindow : Window
{
    private readonly Border border;
    public PillWindow(Action expand, Action moved)
    {
        Width = Height = 56; WindowStyle = WindowStyle.None; AllowsTransparency = true;
        Background = Brushes.Transparent; Topmost = true; ShowInTaskbar = false;
        ResizeMode = ResizeMode.NoResize; Title = "bumblebee win";
        border = new Border { Background = new SolidColorBrush(Color.FromRgb(32, 29, 22)),
            BorderBrush = new SolidColorBrush(Color.FromRgb(99, 82, 53)), BorderThickness = new(1), CornerRadius = new(16), Padding = new(8),
            Child = new Image { Source = new BitmapImage(new Uri("pack://application:,,,/Assets/bee.png")) } };
        Content = border;
        WindowMovement.Attach(this, border, expand, moved);
    }
    public void SetRecording(bool recording) => border.BorderBrush = recording ? Brushes.IndianRed : new SolidColorBrush(Color.FromRgb(99, 82, 53));
}
