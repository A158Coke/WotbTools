// Offline experiment. The host supplies an already resolved binding and local
// time since the trigger. The batch ABI only holds input and output buffers.
namespace {
constexpr int unsupported = -2;
constexpr int missingInput = -1;
enum Window { pending, active, ended };
constexpr unsigned capacity = 2048;
struct Cue {
    double at, duration, rate, repeats, rewind, offset, restart;
};
static_assert(sizeof(Cue) == 7 * sizeof(double), "Unexpected clock stride");
Cue inputs[capacity];
double results[capacity];

double localTime(const Cue& c, double now) {
    if (!__builtin_isfinite(c.at) || !__builtin_isfinite(c.rate) || c.rate <= 0 ||
        !__builtin_isfinite(c.duration) || c.duration <= 0 ||
        !(c.repeats == -1 || (c.repeats >= 1 && c.repeats <= 2147483647 &&
          c.repeats == __builtin_floor(c.repeats))) ||
        !(c.rewind == 0 || c.rewind == 1) ||
        !(c.offset >= 0 && c.offset < c.duration) ||
        !(c.restart == -1 || (c.restart >= 0 && c.restart < c.duration)) ||
        ((c.offset > 0 || c.restart >= 0) && c.repeats != 1)) return unsupported;
    if (now < c.at) return missingInput;
    const double duration = c.duration;
    const double deadline = c.at + (duration * c.repeats - c.offset) / c.rate;
    if (c.repeats > 0 && now >= deadline) {
        if (c.restart < 0) return c.rewind ? 0 : duration;
        const double period = (duration - c.restart) / c.rate;
        if (!(period > 0) || !__builtin_isfinite(period)) return unsupported;
        double cycle = __builtin_floor((now - deadline) / period);
        if (cycle > 2147483647) return unsupported;
        if (deadline + cycle * period > now) --cycle;
        else if (deadline + (cycle + 1) * period <= now) ++cycle;
        return c.restart + (now - (deadline + cycle * period)) * c.rate;
    }
    const double seconds = c.offset + (now - c.at) * c.rate;
    if (c.repeats == 1) return seconds < duration ? seconds : duration;
    if (!__builtin_isfinite(seconds) || seconds / duration > 2147483647) return unsupported;
    // Bounded binary subtraction keeps exact cycle edges and needs no
    // imported libc in the freestanding browser module.
    double residual = seconds;
    if (residual >= duration) {
        double span = duration;
        while (span <= residual * .5) span *= 2;
        while (span >= duration) {
            if (residual >= span) residual -= span;
            span *= .5;
        }
    }
    return residual;
}
}

extern "C" Cue* clockInputs() { return inputs; }
extern "C" double* clockOutputs() { return results; }
extern "C" int phases(unsigned count, double now) {
    if (count > capacity || !__builtin_isfinite(now)) return unsupported;
    for (unsigned i = 0; i < count; ++i) results[i] = localTime(inputs[i], now);
    return static_cast<int>(count);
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

int main(int argc, char** argv) {
    if (argc == 2 && __builtin_strcmp(argv[1], "clocks") == 0) {
        unsigned count;
        if (scanf("%u", &count) != 1 || count > capacity) return 1;
        for (unsigned i = 0; i < count; ++i) {
            Cue& c = inputs[i];
            if (scanf("%lf%lf%lf%lf%lf%lf%lf", &c.at, &c.duration, &c.rate, &c.repeats, &c.rewind,
                      &c.offset, &c.restart) != 7)
                return 1;
        }
        double now;
        while (scanf("%lf", &now) == 1) {
            if (phases(count, now) < 0) return 1;
            for (unsigned i = 0; i < count; ++i) printf("%.17g\n", results[i]);
        }
        return feof(stdin) ? 0 : 1;
    }
    if (argc != 1) return 1;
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
