// Offline experiment. The host supplies an already resolved binding and local
// time since the trigger. No clock, scene pointer or mutable state crosses calls.
namespace {
constexpr int unsupported = -2;
constexpr int missingInput = -1;
enum Window { pending, active, ended };
}

extern "C" int sample(int event, int action, int hasTrigger, double elapsed,
                      double duration, double rate, double delay, int initial, int target) {
    if (!__builtin_isfinite(duration) || duration <= 0 ||
        !__builtin_isfinite(delay) || delay < 0 ||
        !__builtin_isfinite(rate) || rate <= 0) return unsupported;

    const bool fragment = event == 3 && action == 9 && initial >= 0 && target >= 0;
    // Only a host-confirmed event can queue these material actions. These
    // markers are not alpha values or a claim about the client's interpolation.
    const bool fade = event == 4 && (action == 13 || action == 14) && rate == 1;
    if (!fragment && !fade) return unsupported;
    if (!hasTrigger || !__builtin_isfinite(elapsed)) return missingInput;

    const double end = duration / rate + delay;
    if (!__builtin_isfinite(end)) return unsupported;
    if (fragment) return elapsed < end ? initial : target;
    if (elapsed < delay) return pending;
    return elapsed < end ? active : ended;
}

#ifndef __wasm__
#include <stdio.h>

int main() {
    int event, action, known, initial, target;
    double elapsed, duration, rate, delay;
    while (true) {
        const int n = scanf("%d%d%d%lf%lf%lf%lf%d%d", &event, &action, &known, &elapsed,
                            &duration, &rate, &delay, &initial, &target);
        if (n == EOF) return 0;
        if (n != 9) return 1;
        printf("%d\n", sample(event, action, known, elapsed, duration, rate, delay, initial, target));
    }
}
#endif
