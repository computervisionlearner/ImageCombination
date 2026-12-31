// Standalone numerical and throughput probe, not linked into the app.
// clang++ -std=c++17 -O3 -ffp-contract=off filter.cpp -o filter
#include <algorithm>
#include <chrono>
#include <fstream>
#include <iostream>
#include <vector>

using Buffer = std::vector<float>;
using Clock = std::chrono::steady_clock;

// Match JS: double-precision intermediate sums, Float32 rounded after each pass.
Buffer blur(const Buffer &input, int w, int h, int r) {
    Buffer tmp(input.size()), out(input.size());
    std::vector<double> sums(w);
    const double divisor = 2*r+1;
    for (int k = 0; k < 2; ++k) {
        const auto &src = k ? out : input;
        for (int p=0; p<w*h; p+=w) {
            double sum = double(src[p])*(r+1);
            for (int j=1; j<=r; ++j) sum += src[p+std::min(w-1,j)];
            for (int x=0; x<w; ++x) {
                tmp[p+x] = float(sum/divisor);
                sum += double(src[p+std::min(w-1,x+r+1)])-src[p+std::max(0,x-r)];
            }
        }
        for (int x=0; x<w; ++x) sums[x]=double(tmp[x])*(r+1);
        for (int j=1; j<=r; ++j) {
            int row=std::min(h-1,j)*w;
            for (int x=0; x<w; ++x) sums[x]+=tmp[row+x];
        }
        for (int y=0; y<h; ++y) {
            int enter=std::min(h-1,y+r+1)*w, leave=std::max(0,y-r)*w;
            for (int x=0; x<w; ++x) {
                out[y*w+x]=float(sums[x]/divisor);
                sums[x]+=double(tmp[enter+x])-tmp[leave+x];
            }
        }
    }
    return out;
}

int main(int argc, char **argv) {
    if (argc!=2) return 1;
    const int n=816;
    Buffer input(n*n), out;
    for (int i=0; i<n*n; ++i) input[i]=float(((i*97)%65521)-32760)/255;
    std::vector<double> samples;
    for (int pass=0; pass<26; ++pass) {
        auto start=Clock::now();
        auto result=blur(input,n,n,9);
        auto elapsed=std::chrono::duration<double,std::milli>(Clock::now()-start).count();
        if (pass>=5) samples.push_back(elapsed);
        out.swap(result);
    }
    std::sort(samples.begin(),samples.end());
    std::cout<<"C++ filter median ms "<<samples[10]<<"\n";
    std::ofstream file(argv[1],std::ios::binary);
    file.write(reinterpret_cast<const char*>(out.data()),out.size()*sizeof(float));
    return file?0:1;
}
